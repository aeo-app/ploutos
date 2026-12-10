import { BASE, getAuthHeaders } from "./seoApi";

async function call(method, path, body) {
  const res = await fetch(`${BASE}/team${path}`, {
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

export const teamApi = {
  list: () => call("GET", ""),
  invite: (name, email) => call("POST", "", { name, email }),
  remove: (memberId) => call("DELETE", `/${encodeURIComponent(memberId)}`),
};
