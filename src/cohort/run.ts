import type { HttpClient } from "../http/client.js";
import { ApiError } from "../http/errors.js";
import {
  addOrganizationMember,
  setMlEnabled,
  updateOrganizationMemberPermissions,
} from "../api/organizations.js";
import {
  addGroupMember,
  createGroup,
  listGroups,
  updateGroupMemberPermissions,
} from "../api/groups.js";
import { createUser, findUserIdByRut, getUserDetail } from "../api/users.js";
import type { InvoicePermissions, PermissionFlags } from "../api/types.js";
import { displayRut } from "../rut.js";
import {
  isPasswordLongEnough,
  temporaryPasswordFor,
  type CohortPlan,
  type CohortStudent,
} from "./validate.js";

export type GroupOutcome = "creado" | "existente" | "fallido";
export type StudentOutcome =
  | "creado"
  | "existente-actualizado"
  | "existente-omitido"
  | "omitido-contrasena"
  | "fallido";

export interface GroupResult {
  name: string;
  outcome: GroupOutcome;
  id?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface StudentResult {
  name: string;
  rut: string;
  outcome: StudentOutcome;
  detail?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface CohortReport {
  modelsEnabled: boolean | null;
  groups: GroupResult[];
  students: StudentResult[];
}

export interface CohortTotals {
  groupsCreated: number;
  groupsExisting: number;
  groupsFailed: number;
  studentsCreated: number;
  studentsUpdated: number;
  studentsExistingSkipped: number;
  studentsSkippedPassword: number;
  studentsFailed: number;
}

export interface CohortEvent {
  kind: "models" | "group" | "student";
  ok: boolean;
  message: string;
}

export interface CohortOptions {
  updatePermissions: boolean;
  onEvent?: (event: CohortEvent) => void;
}

function describe(error: unknown): { code: string; message: string } {
  return error instanceof ApiError
    ? { code: error.code, message: error.message }
    : {
        code: "UNKNOWN_ERROR",
        message: error instanceof Error ? error.message : "Error desconocido",
      };
}

const isUserConflict = (error: unknown): boolean =>
  error instanceof ApiError && (error.status === 409 || error.code === "USER_CONFLICT");

/** Body for creating a membership: undeclared models flags default to false. */
function forCreate(permissions: InvoicePermissions): PermissionFlags {
  return {
    ...permissions,
    deployModels: permissions.deployModels ?? false,
    readModels: permissions.readModels ?? false,
  };
}

async function applyExistingPermissions(
  client: HttpClient,
  plan: CohortPlan,
  student: CohortStudent,
  groupId: string,
): Promise<string> {
  const userId = await findUserIdByRut(client, student.rut);
  if (!userId) {
    throw new ApiError("El usuario existe pero no se pudo localizar por RUT.", "USER_NOT_FOUND");
  }
  const detail = await getUserDetail(client, userId);
  const org = detail.memberships.find((m) => m.organization.id === plan.organizationId);
  // PUT: models flags the file does not declare are omitted (left unchanged).
  const orgPerms = plan.organizationPermissions;
  const groupPerms = plan.groupPermissions;

  if (org) {
    await updateOrganizationMemberPermissions(client, plan.organizationId, userId, orgPerms);
  } else {
    await addOrganizationMember(client, plan.organizationId, {
      rut: student.rut,
      role: "USER",
      permissions: forCreate(orgPerms),
    });
  }
  const inGroup = org?.groups.some((g) => g.group.id === groupId) ?? false;
  if (inGroup) {
    await updateGroupMemberPermissions(client, plan.organizationId, groupId, userId, groupPerms);
  } else {
    await addGroupMember(client, plan.organizationId, groupId, {
      userId,
      permissions: forCreate(groupPerms),
    });
  }
  return inGroup ? "permisos actualizados" : "permisos actualizados y agregado al grupo";
}

/** Provisions the cohort; a failure on one item never stops the others. */
export async function runCohort(
  client: HttpClient,
  plan: CohortPlan,
  options: CohortOptions,
): Promise<CohortReport> {
  const emit = (event: CohortEvent) => options.onEvent?.(event);
  const report: CohortReport = { modelsEnabled: null, groups: [], students: [] };

  if (plan.enableModels) {
    try {
      report.modelsEnabled = await setMlEnabled(client, plan.organizationId, true);
      emit({ kind: "models", ok: true, message: "Modelos habilitados en la organización" });
    } catch (error) {
      const { code, message } = describe(error);
      report.modelsEnabled = false;
      emit({ kind: "models", ok: false, message: `No se pudo habilitar modelos - ${code}: ${message}` });
    }
  }

  // Groups: reuse by exact name, otherwise create.
  const groupIds = new Map<string, string>();
  let existing: Map<string, string> | null = null;
  let listError: { code: string; message: string } | null = null;
  try {
    existing = new Map(
      (await listGroups(client, plan.organizationId)).map((g) => [g.name, g.id]),
    );
  } catch (error) {
    listError = describe(error);
  }
  for (const student of plan.students) {
    const name = student.group;
    if (listError || !existing) {
      const err = listError ?? { code: "UNKNOWN_ERROR", message: "Error desconocido" };
      report.groups.push({ name, outcome: "fallido", errorCode: err.code, errorMessage: err.message });
      emit({ kind: "group", ok: false, message: `${name} - ${err.code}: ${err.message}` });
      continue;
    }
    const found = existing.get(name);
    if (found) {
      groupIds.set(name, found);
      report.groups.push({ name, outcome: "existente", id: found });
      emit({ kind: "group", ok: true, message: `existente ${name} (${found})` });
      continue;
    }
    try {
      const group = await createGroup(client, plan.organizationId, { name });
      groupIds.set(name, group.id);
      report.groups.push({ name, outcome: "creado", id: group.id });
      emit({ kind: "group", ok: true, message: `creado ${name} (${group.id})` });
    } catch (error) {
      const { code, message } = describe(error);
      report.groups.push({ name, outcome: "fallido", errorCode: code, errorMessage: message });
      emit({ kind: "group", ok: false, message: `${name} - ${code}: ${message}` });
    }
  }

  // Students.
  for (const student of plan.students) {
    const label = `${displayRut(student.rut)}  ${student.name}`;
    const base = { name: student.name, rut: displayRut(student.rut) };
    const push = (result: Omit<StudentResult, "name" | "rut">, ok: boolean, message: string) => {
      report.students.push({ ...base, ...result });
      emit({ kind: "student", ok, message: `${message} ${label}` });
    };

    if (!isPasswordLongEnough(student)) {
      push(
        { outcome: "omitido-contrasena", errorCode: "PASSWORD_TOO_SHORT" },
        false,
        "OMITIDO (contraseña temporal demasiado corta)",
      );
      continue;
    }
    const groupId = groupIds.get(student.group);
    if (!groupId) {
      push(
        { outcome: "fallido", errorCode: "GROUP_UNAVAILABLE", errorMessage: "El grupo no está disponible." },
        false,
        "FAIL (grupo no disponible)",
      );
      continue;
    }

    try {
      await createUser(client, {
        name: student.name,
        rut: student.rut,
        temporaryPassword: temporaryPasswordFor(student),
        memberships: [
          {
            organizationId: plan.organizationId,
            role: "USER",
            permissions: forCreate(plan.organizationPermissions),
            groups: [{ groupId, permissions: forCreate(plan.groupPermissions) }],
          },
        ],
      });
      push({ outcome: "creado" }, true, "creado");
    } catch (error) {
      if (!isUserConflict(error)) {
        const { code, message } = describe(error);
        push({ outcome: "fallido", errorCode: code, errorMessage: message }, false, `FAIL ${code}: ${message} -`);
        continue;
      }
      if (!options.updatePermissions) {
        push(
          { outcome: "existente-omitido", detail: "ya existe; use --update-permissions" },
          true,
          "existente (sin cambios)",
        );
        continue;
      }
      try {
        const detail = await applyExistingPermissions(client, plan, student, groupId);
        push({ outcome: "existente-actualizado", detail }, true, `existente (${detail})`);
      } catch (inner) {
        const { code, message } = describe(inner);
        push({ outcome: "fallido", errorCode: code, errorMessage: message }, false, `FAIL ${code}: ${message} -`);
      }
    }
  }
  return report;
}

export function cohortTotals(report: CohortReport): CohortTotals {
  const g = (o: GroupOutcome) => report.groups.filter((x) => x.outcome === o).length;
  const s = (o: StudentOutcome) => report.students.filter((x) => x.outcome === o).length;
  return {
    groupsCreated: g("creado"),
    groupsExisting: g("existente"),
    groupsFailed: g("fallido"),
    studentsCreated: s("creado"),
    studentsUpdated: s("existente-actualizado"),
    studentsExistingSkipped: s("existente-omitido"),
    studentsSkippedPassword: s("omitido-contrasena"),
    studentsFailed: s("fallido"),
  };
}

export function cohortSucceeded(report: CohortReport): boolean {
  const t = cohortTotals(report);
  return (
    report.modelsEnabled !== false &&
    t.groupsFailed === 0 &&
    t.studentsFailed === 0 &&
    t.studentsSkippedPassword === 0
  );
}
