import type { HttpClient } from "../http/client.js";
import { parseResponse } from "./parse.js";
import {
  OrganizationCreateResponseSchema,
  OrganizationListResponseSchema,
  OrganizationUpdateResponseSchema,
} from "./schemas.js";
import type { InvoicePermissions, Organization, PermissionFlags } from "./types.js";

const PAGE_SIZE = 100; // MAX_PAGE_SIZE in the backend pagination module.

/** GET /organizations, following pages until every organization is read. */
export async function listOrganizations(
  client: HttpClient,
): Promise<Organization[]> {
  const all: Organization[] = [];
  for (let page = 1; ; page += 1) {
    const raw = await client.request<unknown>("GET", "/organizations", {
      query: { page, pageSize: PAGE_SIZE },
    });
    const result = parseResponse(
      OrganizationListResponseSchema,
      raw,
      "GET /organizations",
    );
    all.push(...result.organizations);
    if (result.organizations.length === 0 || all.length >= result.total) break;
  }
  return all;
}

export interface CreateOrganizationInput {
  name: string;
  slug: string;
  description?: string;
  firstAdminRut: string;
}

export async function createOrganization(
  client: HttpClient,
  input: CreateOrganizationInput,
): Promise<Organization> {
  const raw = await client.request<unknown>("POST", "/organizations", {
    body: input,
  });
  return parseResponse(
    OrganizationCreateResponseSchema,
    raw,
    "POST /organizations",
  ).organization;
}

/** PATCH /organizations/{id} { mlEnabled } (idempotent; platform administrator). */
export async function setMlEnabled(
  client: HttpClient,
  organizationId: string,
  mlEnabled: boolean,
): Promise<boolean> {
  const path = `/organizations/${encodeURIComponent(organizationId)}`;
  const raw = await client.request<unknown>("PATCH", path, {
    body: { mlEnabled },
  });
  return parseResponse(OrganizationUpdateResponseSchema, raw, `PATCH ${path}`)
    .organization.mlEnabled;
}

/** POST /organizations/{id}/memberships: adds an existing user by RUT. */
export async function addOrganizationMember(
  client: HttpClient,
  organizationId: string,
  input: { rut: string; role: "ADMIN" | "USER"; permissions: PermissionFlags },
): Promise<void> {
  const path = `/organizations/${encodeURIComponent(organizationId)}/memberships`;
  await client.request<unknown>("POST", path, { body: input });
}

/** PUT /organizations/{id}/memberships/{userId}/permissions. */
export async function updateOrganizationMemberPermissions(
  client: HttpClient,
  organizationId: string,
  userId: string,
  permissions: InvoicePermissions,
): Promise<void> {
  const path = `/organizations/${encodeURIComponent(organizationId)}/memberships/${encodeURIComponent(userId)}/permissions`;
  await client.request<unknown>("PUT", path, { body: { permissions } });
}
