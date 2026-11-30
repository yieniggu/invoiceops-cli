import { readFile } from "node:fs/promises";
import { z } from "zod";

import type { InvoicePermissions } from "../api/types.js";
import {
  BatchFileError,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  PermissionsSchema,
} from "../batch/validate.js";
import { canonicalRut, toApiRut } from "../rut.js";

const hasNoNul = (value: string) => !value.includes("\u0000");
const text = (max: number) =>
  z.string().trim().min(1).max(max).refine(hasNoNul, "NUL not allowed");

/**
 * Models flags stay optional here: a file that omits them must not touch them on
 * PUT ("omitted = unchanged"); POST bodies apply the `false` default.
 */
const CohortPermissionsSchema = PermissionsSchema.extend({
  deployModels: z.boolean().optional(),
  readModels: z.boolean().optional(),
});

const StudentSchema = z.strictObject({
  name: text(120),
  rut: z.string().refine((v) => canonicalRut(v) !== null, "Invalid RUT (check digit)"),
  // Kept for the roster only: POST /admin/users does not accept an email.
  email: z.email().optional(),
  group: text(120),
  // Optional explicit password; when absent the RUT body is used.
  temporaryPassword: z.string().min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH).optional(),
});

const CohortSchema = z.strictObject({
  organizationId: z.uuid(),
  enableModels: z.boolean().default(false),
  organizationPermissions: CohortPermissionsSchema,
  groupPermissions: CohortPermissionsSchema,
  students: z.array(StudentSchema).min(1).max(500),
});

export interface CohortStudent {
  name: string;
  /** API form, "12345678-5". */
  rut: string;
  email?: string;
  group: string;
  /** Explicit temporary password; never printed. */
  temporaryPassword?: string;
}

export interface CohortPlan {
  organizationId: string;
  enableModels: boolean;
  /** Models flags are present only when the file declares them. */
  organizationPermissions: InvoicePermissions;
  groupPermissions: InvoicePermissions;
  students: CohortStudent[];
}

/** The temporary password of a student: the explicit one, else the RUT body without the check digit. */
export function temporaryPasswordFor(student: Pick<CohortStudent, "rut" | "temporaryPassword">): string {
  return (
    student.temporaryPassword ?? student.rut.replace(/[^0-9Kk]/g, "").slice(0, -1)
  );
}

export function isPasswordLongEnough(student: Pick<CohortStudent, "rut" | "temporaryPassword">): boolean {
  return temporaryPasswordFor(student).length >= MIN_PASSWORD_LENGTH;
}

/** Students whose password is below the API minimum (they are skipped). */
export function shortPasswordStudents(plan: CohortPlan): CohortStudent[] {
  return plan.students.filter((s) => !isPasswordLongEnough(s));
}

export function explicitPasswordCount(plan: CohortPlan): number {
  return plan.students.filter((s) => s.temporaryPassword !== undefined).length;
}

function formatPath(path: ReadonlyArray<PropertyKey>): string {
  return path.reduce<string>(
    (acc, part) => (typeof part === "number" ? `${acc}[${part}]` : `${acc}.${String(part)}`),
    "cohort",
  );
}

/** Validates parsed JSON; throws BatchFileError listing every problem. */
export function validateCohort(data: unknown): CohortPlan {
  const parsed = CohortSchema.safeParse(data);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${formatPath(i.path)}: ${i.message}`);
    throw new BatchFileError(
      `El archivo tiene ${issues.length} problema(s) de validación.`,
      issues,
    );
  }

  const issues: string[] = [];
  const ruts = new Map<string, number>();
  const groups = new Map<string, number>();
  parsed.data.students.forEach((student, index) => {
    const rut = canonicalRut(student.rut) ?? student.rut;
    const firstRut = ruts.get(rut);
    if (firstRut !== undefined) {
      issues.push(`cohort.students[${index}].rut: duplicates students[${firstRut}]`);
    } else ruts.set(rut, index);
    const firstGroup = groups.get(student.group);
    if (firstGroup !== undefined) {
      issues.push(`cohort.students[${index}].group: duplicates students[${firstGroup}]`);
    } else groups.set(student.group, index);
  });
  if (issues.length > 0) {
    throw new BatchFileError(
      `El archivo tiene ${issues.length} problema(s) de validación.`,
      issues,
    );
  }

  const { students, ...rest } = parsed.data;
  return {
    ...rest,
    students: students.map((s) => ({
      name: s.name,
      rut: toApiRut(s.rut),
      group: s.group,
      ...(s.email ? { email: s.email } : {}),
      ...(s.temporaryPassword !== undefined ? { temporaryPassword: s.temporaryPassword } : {}),
    })),
  };
}

export async function loadCohortFile(path: string): Promise<CohortPlan> {
  let content: string;
  try {
    content = await readFile(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "desconocido";
    throw new BatchFileError(`No se pudo leer el archivo "${path}" (${code}).`);
  }
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    throw new BatchFileError(`El archivo "${path}" no es JSON válido.`);
  }
  return validateCohort(data);
}
