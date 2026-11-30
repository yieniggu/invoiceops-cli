import * as p from "@clack/prompts";

import { BatchFileError } from "../batch/validate.js";
import {
  cohortSucceeded,
  cohortTotals,
  runCohort,
} from "../cohort/run.js";
import {
  explicitPasswordCount,
  loadCohortFile,
  shortPasswordStudents,
  type CohortPlan,
} from "../cohort/validate.js";
import { displayRut } from "../rut.js";
import type { Session } from "../session.js";
import { ask } from "../ui.js";
import { loadOrganizationNames } from "./importUsers.js";

/** Reads and validates a cohort file; prints the issues and returns null on failure. */
export async function loadCohortOrReport(path: string): Promise<CohortPlan | null> {
  try {
    return await loadCohortFile(path);
  } catch (error) {
    if (error instanceof BatchFileError) {
      p.log.error(error.message);
      if (error.issues.length > 0) {
        p.log.message(error.issues.slice(0, 30).map((i) => `- ${i}`).join("\n"));
        if (error.issues.length > 30) p.log.message(`... y ${error.issues.length - 30} más`);
      }
      return null;
    }
    throw error;
  }
}

const flags = (perms: object) =>
  Object.entries(perms)
    .filter(([, v]) => v === true)
    .map(([k]) => k)
    .join(", ") || "ninguno";

export async function cohortProvisionCommand(
  session: Session,
  path: string,
  options: { yes: boolean; updatePermissions: boolean; preloaded?: CohortPlan },
): Promise<boolean> {
  const plan = options.preloaded ?? (await loadCohortOrReport(path));
  if (!plan) return false;

  const names = await loadOrganizationNames(session);
  const short = shortPasswordStudents(plan);
  const explicit = explicitPasswordCount(plan);
  p.note(
    [
      `Organización: ${names.get(plan.organizationId) ?? plan.organizationId}`,
      `Habilitar modelos: ${plan.enableModels ? "sí" : "no"}`,
      `Estudiantes: ${plan.students.length} (un grupo propio cada uno)`,
      `Permisos de organización: ${flags(plan.organizationPermissions)}`,
      `Permisos de grupo: ${flags(plan.groupPermissions)}`,
      `Usuarios existentes: ${options.updatePermissions ? "se actualizan sus permisos" : "se omiten (use --update-permissions)"}`,
      "El correo del archivo no se envía: la API de creación no lo acepta.",
      `Contraseñas explícitas: ${explicit} de ${plan.students.length} (el resto usa el RUT sin dígito verificador)`,
      ...(short.length > 0
        ? [
            `Se omitirán ${short.length} estudiante(s) por contraseña temporal demasiado corta:`,
            ...short.map((s) => `- ${displayRut(s.rut)}  ${s.name}`),
          ]
        : []),
    ].join("\n"),
    "Resumen de la cohorte",
  );

  if (!options.yes) {
    const go = ask(await p.confirm({ message: "¿Provisionar esta cohorte?" }));
    if (!go) {
      p.log.warn("Operación cancelada.");
      return false;
    }
  }

  const report = await runCohort(session.client, plan, {
    updatePermissions: options.updatePermissions,
    onEvent: (event) =>
      event.ok ? p.log.success(event.message) : p.log.error(event.message),
  });

  const t = cohortTotals(report);
  p.log.info(
    [
      `Grupos: ${t.groupsCreated} creados, ${t.groupsExisting} existentes, ${t.groupsFailed} fallidos.`,
      `Estudiantes: ${t.studentsCreated} creados, ${t.studentsUpdated} actualizados, ${t.studentsExistingSkipped} existentes sin cambios, ${t.studentsSkippedPassword} omitidos por contraseña corta, ${t.studentsFailed} fallidos.`,
    ].join("\n"),
  );
  p.log.info("Contraseña temporal: la indicada en el archivo o, si falta, el RUT sin dígito verificador (no se imprime ni se guarda).");
  return cohortSucceeded(report);
}
