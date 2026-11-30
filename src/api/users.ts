import type { HttpClient } from "../http/client.js";
import { parseResponse } from "./parse.js";
import { canonicalRut } from "../rut.js";
import {
  AdminUserDetailResponseSchema,
  AdminUserListResponseSchema,
  CreateUserResponseSchema,
  type AdminUserDetail,
} from "./schemas.js";
import type { CreateUserRequest, CreateUserResponse } from "./types.js";

/** POST /admin/users (platform administrator only). */
export async function createUser(
  client: HttpClient,
  request: CreateUserRequest,
): Promise<CreateUserResponse> {
  const raw = await client.request<unknown>("POST", "/admin/users", {
    body: request,
  });
  return parseResponse(CreateUserResponseSchema, raw, "POST /admin/users");
}

/** Finds a user by canonical RUT through GET /admin/users?search=; null when absent. */
export async function findUserIdByRut(
  client: HttpClient,
  apiRut: string,
): Promise<string | null> {
  const raw = await client.request<unknown>("GET", "/admin/users", {
    query: { search: apiRut, pageSize: 100 },
  });
  const { users } = parseResponse(
    AdminUserListResponseSchema,
    raw,
    "GET /admin/users",
  );
  const wanted = canonicalRut(apiRut);
  return users.find((u) => canonicalRut(u.rut) === wanted)?.id ?? null;
}

/** GET /admin/users/{id}: memberships with permissions. */
export async function getUserDetail(
  client: HttpClient,
  userId: string,
): Promise<AdminUserDetail> {
  const path = `/admin/users/${encodeURIComponent(userId)}`;
  const raw = await client.request<unknown>("GET", path);
  return parseResponse(AdminUserDetailResponseSchema, raw, `GET ${path}`);
}
