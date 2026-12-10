import { BASE, getAuthHeaders } from "./seoApi";

async function call(method, path, body) {
  const res = await fetch(`${BASE}/workspaces${path}`, {
    method,
    headers: getAuthHeaders(),
    cache: "no-store",
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = Array.isArray(data?.detail) ? data.detail.map(d => d.msg).join(" ") : data?.detail;
    const err = new Error(detail || "Something went wrong. Please try again.");
    err.status = res.status;
    throw err;
  }
  return data;
}

export const workspaceApi = {
  list: () => call("GET", ""),
  add: (domain, name, country, email) => call("POST", "", { domain, name, country, email }),
  update: (id, patch) => call("PATCH", `/${encodeURIComponent(id).replace(/%3A/g, ":")}`, patch),
};
