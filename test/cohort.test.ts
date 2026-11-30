import { describe, expect, it } from "vitest";

import { BatchFileError } from "../src/batch/validate.js";
import { cohortSucceeded, cohortTotals, runCohort } from "../src/cohort/run.js";
import { explicitPasswordCount, shortPasswordStudents, validateCohort } from "../src/cohort/validate.js";
import { routedClient } from "./helpers.js";

const ORG = "296216de-93b0-485f-9c4a-5f1ed91f0217";
const orgPerms = { readInvoices: true, createInvoices: false, deleteOwnInvoices: false, deleteOthersInvoices: false, deployModels: false, readModels: false };
const groupPerms = { readInvoices: true, createInvoices: true, deleteOwnInvoices: true, deleteOthersInvoices: true, deployModels: true, readModels: true };

const ana = { name: "Ana Uno", rut: "12345678-5", email: "ana@example.test", group: "Ana Uno" };
const bob = { name: "Bob Dos", rut: "15346639-4", group: "Bob Dos" };
const short = { name: "Short Rut", rut: "8998605-2", group: "Short Rut" };

const file = (students: object[] = [ana, bob], extra: object = {}) => ({
  organizationId: ORG,
  enableModels: true,
  organizationPermissions: orgPerms,
  groupPermissions: groupPerms,
  students,
  ...extra,
});

function issuesOf(data: unknown): string[] {
  try {
    validateCohort(data);
  } catch (error) {
    if (error instanceof BatchFileError) return error.issues;
    throw error;
  }
  return [];
}

describe("validateCohort", () => {
  it("normalizes RUTs to API form and drops nothing else", () => {
    const plan = validateCohort(file([{ ...ana, rut: "12.345.678-5" }]));
    expect(plan.students[0]?.rut).toBe("12345678-5");
    expect(plan.groupPermissions.deployModels).toBe(true);
  });

  it("keeps undeclared models flags undeclared", () => {
    const rest = { ...orgPerms } as Partial<typeof orgPerms>;
    delete rest.deployModels;
    delete rest.readModels;
    const plan = validateCohort(file([ana], { organizationPermissions: rest }));
    expect(plan.organizationPermissions).not.toHaveProperty("deployModels");
    expect(plan.organizationPermissions).not.toHaveProperty("readModels");
  });

  it("rejects a bad check digit, duplicate RUTs and duplicate groups", () => {
    expect(issuesOf(file([{ ...ana, rut: "12345678-8" }])).join()).toContain("Invalid RUT");
    expect(issuesOf(file([ana, { ...bob, rut: ana.rut }])).join()).toContain("rut: duplicates");
    expect(issuesOf(file([ana, { ...bob, group: ana.group }])).join()).toContain("group: duplicates");
  });

  it("rejects unknown fields and missing required fields", () => {
    expect(issuesOf(file([{ ...ana, phone: "1" }])).join()).toContain("phone");
    expect(issuesOf(file([{ name: "X", rut: ana.rut }])).join()).toContain("group");
    expect(issuesOf(file([ana], { surprise: true })).join()).toContain("surprise");
  });

  it("flags students whose temporary password is below the API minimum", () => {
    const plan = validateCohort(file([ana, short]));
    expect(shortPasswordStudents(plan).map((s) => s.rut)).toEqual(["8998605-2"]);
    expect(explicitPasswordCount(plan)).toBe(0);
  });

  it("accepts an explicit password that rescues a short RUT body", () => {
    const plan = validateCohort(file([{ ...short, temporaryPassword: "08998605" }]));
    expect(shortPasswordStudents(plan)).toEqual([]);
    expect(explicitPasswordCount(plan)).toBe(1);
  });

  it("rejects explicit passwords outside 8 to 256 characters", () => {
    expect(issuesOf(file([{ ...ana, temporaryPassword: "1234567" }])).join()).toContain("temporaryPassword");
    expect(issuesOf(file([{ ...ana, temporaryPassword: "x".repeat(257) }])).join()).toContain("temporaryPassword");
  });
});

interface World {
  groups?: { id: string; name: string }[];
  existingRuts?: string[];
  failRuts?: string[];
  inGroup?: boolean;
  mlFails?: boolean;
}

function setup(world: World = {}) {
  const harness = routedClient((method, path) => {
    if (method === "PATCH" && path === `/organizations/${ORG}`) {
      return world.mlFails
        ? Response.json({ error: { code: "FORBIDDEN", message: "no" } }, { status: 403 })
        : Response.json({ organization: { id: ORG, mlEnabled: true } });
    }
    if (method === "GET" && path === `/organizations/${ORG}/groups`) {
      return Response.json({
        groups: (world.groups ?? []).map((g) => ({ ...g, organizationId: ORG, description: null })),
      });
    }
    if (method === "POST" && path === `/organizations/${ORG}/groups`) {
      return Response.json(
        { group: { id: `new-${harness.requests.length}`, organizationId: ORG, name: "n", description: null } },
        { status: 201 },
      );
    }
    if (method === "POST" && path === "/admin/users") {
      const body = harness.requests.at(-1)?.body as { rut: string };
      if (world.failRuts?.includes(body.rut)) {
        return Response.json({ error: { code: "INTERNAL", message: "boom" } }, { status: 500 });
      }
      if (world.existingRuts?.includes(body.rut)) {
        return Response.json({ error: { code: "USER_CONFLICT", message: "exists" } }, { status: 409 });
      }
      return Response.json({ user: { id: "u", name: "n", rut: body.rut, mustChangePassword: true }, memberships: [] }, { status: 201 });
    }
    if (method === "GET" && path === "/admin/users") {
      return Response.json({ users: [{ id: "user-9", name: "n", rut: "12345678-5" }], total: 1 });
    }
    if (method === "GET" && path === "/admin/users/user-9") {
      const flags = { readInvoices: false, createInvoices: false, deleteOwnInvoices: false, deleteOthersInvoices: false, deployModels: false, readModels: false };
      return Response.json({
        user: { id: "user-9", name: "n", rut: "12345678-5" },
        memberships: [
          {
            organization: { id: ORG },
            role: "USER",
            permissions: flags,
            groups: world.inGroup ? [{ group: { id: "g-ana" }, permissions: flags }] : [],
          },
        ],
      });
    }
    if (method === "PUT" || (method === "POST" && path.includes("/memberships"))) {
      return Response.json({ membership: {} });
    }
    return undefined;
  });
  return harness;
}

const plan = (students: object[] = [ana, bob]) => validateCohort(file(students));
const find = (h: ReturnType<typeof setup>, method: string, suffix: string) =>
  h.requests.filter((r) => r.method === method && r.path.endsWith(suffix));

describe("runCohort", () => {
  it("turns models on, creates missing groups and reuses exact matches", async () => {
    const h = setup({ groups: [{ id: "g-ana", name: "Ana Uno" }] });
    const report = await runCohort(h.client, plan(), { updatePermissions: false });
    expect(find(h, "PATCH", ORG)[0]?.body).toEqual({ mlEnabled: true });
    expect(report.groups.map((g) => g.outcome)).toEqual(["existente", "creado"]);
    expect(find(h, "POST", "/groups")).toHaveLength(1);
    expect(find(h, "POST", "/groups")[0]?.body).toEqual({ name: "Bob Dos" });
  });

  it("does not patch mlEnabled when enableModels is false", async () => {
    const h = setup();
    await runCohort(h.client, validateCohort(file([ana], { enableModels: false })), { updatePermissions: false });
    expect(find(h, "PATCH", ORG)).toHaveLength(0);
  });

  it("creates users with the RUT-body password, memberships and deployModels, and no email", async () => {
    const h = setup({ groups: [{ id: "g-ana", name: "Ana Uno" }] });
    await runCohort(h.client, plan([ana]), { updatePermissions: false });
    expect(find(h, "POST", "/admin/users")[0]?.body).toEqual({
      name: "Ana Uno",
      rut: "12345678-5",
      temporaryPassword: "12345678",
      memberships: [
        { organizationId: ORG, role: "USER", permissions: orgPerms, groups: [{ groupId: "g-ana", permissions: groupPerms }] },
      ],
    });
  });

  it("uses the explicit password instead of the RUT body", async () => {
    const h = setup({ groups: [{ id: "g-s", name: "Short Rut" }] });
    const report = await runCohort(h.client, plan([{ ...short, temporaryPassword: "08998605" }]), { updatePermissions: false });
    expect(report.students[0]?.outcome).toBe("creado");
    expect(find(h, "POST", "/admin/users")[0]?.body).toMatchObject({ temporaryPassword: "08998605" });
    expect(JSON.stringify(report)).not.toContain("08998605");
  });

  it("skips students whose password would be too short without sending them", async () => {
    const h = setup();
    const report = await runCohort(h.client, plan([short, bob]), { updatePermissions: false });
    expect(report.students.map((s) => s.outcome)).toEqual(["omitido-contrasena", "creado"]);
    expect(find(h, "POST", "/admin/users")).toHaveLength(1);
  });

  it("reports an existing user and changes nothing without --update-permissions", async () => {
    const h = setup({ existingRuts: ["12345678-5"] });
    const report = await runCohort(h.client, plan([ana]), { updatePermissions: false });
    expect(report.students[0]?.outcome).toBe("existente-omitido");
    expect(h.requests.some((r) => r.method === "PUT")).toBe(false);
  });

  it("updates organization and group permissions of an existing user with --update-permissions", async () => {
    const h = setup({ existingRuts: ["12345678-5"], inGroup: true, groups: [{ id: "g-ana", name: "Ana Uno" }] });
    const report = await runCohort(h.client, plan([ana]), { updatePermissions: true });
    expect(report.students[0]?.outcome).toBe("existente-actualizado");
    expect(find(h, "PUT", "/memberships/user-9/permissions").map((r) => r.body)).toEqual([
      { permissions: orgPerms },
      { permissions: groupPerms },
    ]);
  });

  it("omits undeclared models flags from PUT bodies and sends declared ones", async () => {
    const legacy = { readInvoices: true, createInvoices: false, deleteOwnInvoices: false, deleteOthersInvoices: false };
    const h = setup({ existingRuts: ["12345678-5"], inGroup: true, groups: [{ id: "g-ana", name: "Ana Uno" }] });
    const p = validateCohort(file([ana], { organizationPermissions: legacy, groupPermissions: { ...legacy, readModels: true } }));
    await runCohort(h.client, p, { updatePermissions: true });
    const [org, group] = find(h, "PUT", "/memberships/user-9/permissions").map((r) => (r.body as { permissions: object }).permissions);
    expect(org).toEqual(legacy);
    expect(org).not.toHaveProperty("readModels");
    expect(org).not.toHaveProperty("deployModels");
    expect(group).toEqual({ ...legacy, readModels: true });
    expect(group).not.toHaveProperty("deployModels");
  });

  it("sends false defaults for undeclared models flags when creating", async () => {
    const legacy = { readInvoices: true, createInvoices: false, deleteOwnInvoices: false, deleteOthersInvoices: false };
    const h = setup({ groups: [{ id: "g-ana", name: "Ana Uno" }] });
    await runCohort(h.client, validateCohort(file([ana], { organizationPermissions: legacy, groupPermissions: { ...legacy, readModels: true } })), { updatePermissions: false });
    expect((find(h, "POST", "/admin/users")[0]?.body as { memberships: object[] }).memberships[0]).toEqual({
      organizationId: ORG,
      role: "USER",
      permissions: { ...legacy, deployModels: false, readModels: false },
      groups: [{ groupId: "g-ana", permissions: { ...legacy, deployModels: false, readModels: true } }],
    });
  });

  it("adds an existing user to the group when the membership is missing", async () => {
    const h = setup({ existingRuts: ["12345678-5"], inGroup: false, groups: [{ id: "g-ana", name: "Ana Uno" }] });
    await runCohort(h.client, plan([ana]), { updatePermissions: true });
    expect(find(h, "POST", "/groups/g-ana/memberships")[0]?.body).toEqual({ userId: "user-9", permissions: groupPerms });
  });

  it("continues after failures and reports totals", async () => {
    const h = setup({ failRuts: ["12345678-5"], existingRuts: ["13269435-4"] });
    const third = { name: "Cy Tres", rut: "13269435-4", group: "Cy Tres" };
    const report = await runCohort(h.client, plan([ana, bob, third]), { updatePermissions: false });
    expect(cohortTotals(report)).toMatchObject({
      groupsCreated: 3,
      studentsCreated: 1,
      studentsFailed: 1,
      studentsExistingSkipped: 1,
    });
    expect(cohortSucceeded(report)).toBe(false);
  });

  it("keeps going when enabling models fails and marks the run unsuccessful", async () => {
    const h = setup({ mlFails: true });
    const report = await runCohort(h.client, plan([bob]), { updatePermissions: false });
    expect(report.modelsEnabled).toBe(false);
    expect(report.students[0]?.outcome).toBe("creado");
    expect(cohortSucceeded(report)).toBe(false);
  });

  it("never exposes the temporary password in the report", async () => {
    const h = setup();
    const report = await runCohort(h.client, plan([ana]), { updatePermissions: false });
    expect(JSON.stringify(report)).not.toContain("12345678\"");
  });
});
