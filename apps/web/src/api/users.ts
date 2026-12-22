// Admin user provisioning (PR B of the user-system plan). Talks to the
// gateway's admin-tier `/v1/admin/users` surface, which is gated by
// `require_admin` — a non-admin caller 403s, so these helpers are only
// wired from the admin-only Users panel.

import { apiFetch } from "./http";
import type { Role } from "./client";

/** A real account as the admin list returns it (no credential material). */
export interface AdminUser {
  id: number;
  username: string | null;
  display_name: string | null;
  role: Role;
  created_at: number;
}

/** Roles the provisioning UI can assign. Guests come from the guest-code
 *  flow (PR D), never this endpoint. */
export type ProvisionRole = "admin" | "user";

export interface NewAccount {
  username: string;
  display_name?: string;
  password: string;
  role: ProvisionRole;
}

async function errorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { message?: string };
    if (body.message) return body.message;
  } catch {
    /* non-JSON body */
  }
  return `${fallback} (HTTP ${res.status})`;
}

export async function listUsers(): Promise<AdminUser[]> {
  const res = await apiFetch("/v1/admin/users");
  if (!res.ok) throw new Error(await errorMessage(res, "could not load users"));
  const body = (await res.json()) as { users: AdminUser[] };
  return body.users;
}

/** Create a real account. Returns the new id. Throws a friendly message on
 *  a duplicate username (409) or validation failure (400). */
export async function createUser(input: NewAccount): Promise<number> {
  const res = await apiFetch("/v1/admin/users", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "could not create user"));
  const body = (await res.json()) as { id: number };
  return body.id;
}

export async function deleteUser(id: number): Promise<void> {
  const res = await apiFetch(`/v1/admin/users/${id}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await errorMessage(res, "could not delete user"));
}

export async function resetUserPassword(id: number, password: string): Promise<void> {
  const res = await apiFetch(`/v1/admin/users/${id}/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "could not reset password"));
}
