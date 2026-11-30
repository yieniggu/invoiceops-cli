import type { HttpClient } from "../http/client.js";
import { parseResponse } from "./parse.js";
import { GroupListResponseSchema, GroupResponseSchema } from "./schemas.js";
import type { Group, InvoicePermissions, PermissionFlags } from "./types.js";

/** GET /organizations/{organizationId}/groups (not paginated). */
export async function listGroups(
  client: HttpClient,
  organizationId: string,
): Promise<Group[]> {
  const path = `/organizations/${encodeURIComponent(organizationId)}/groups`;
  const result = await client.request<unknown>("GET", path);
  return parseResponse(GroupListResponseSchema, result, `GET ${path}`).groups;
}

export async function createGroup(
  client: HttpClient,
  organizationId: string,
  input: { name: string; description?: string },
): Promise<Group> {
  const path = `/organizations/${encodeURIComponent(organizationId)}/groups`;
  const result = await client.request<unknown>("POST", path, { body: input });
  return parseResponse(GroupResponseSchema, result, `POST ${path}`).group;
}

/** POST /organizations/{org}/groups/{group}/memberships. */
export async function addGroupMember(
  client: HttpClient,
  organizationId: string,
  groupId: string,
  input: { userId: string; permissions: PermissionFlags },
): Promise<void> {
  const path = `/organizations/${encodeURIComponent(organizationId)}/groups/${encodeURIComponent(groupId)}/memberships`;
  await client.request<unknown>("POST", path, { body: input });
}

/** PUT /organizations/{org}/groups/{group}/memberships/{userId}/permissions. */
export async function updateGroupMemberPermissions(
  client: HttpClient,
  organizationId: string,
  groupId: string,
  userId: string,
  permissions: InvoicePermissions,
): Promise<void> {
  const path = `/organizations/${encodeURIComponent(organizationId)}/groups/${encodeURIComponent(groupId)}/memberships/${encodeURIComponent(userId)}/permissions`;
  await client.request<unknown>("PUT", path, { body: { permissions } });
}
