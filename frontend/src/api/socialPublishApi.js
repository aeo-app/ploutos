import { ApiError } from "./authApi";
import { BASE, checkAuthTokens, getAuthHeaders, getActAs } from "./seoApi";
import { adminAeoApi } from "./adminApi";
import { prepPhoto } from "../utils/photoPrep";

// Phone photos are 5-10 MB and the server's front door refuses large bodies (413) — shrink before sending.
async function shrunk(file) {
  if (!file || !/^image\/(jpeg|png|webp)$/i.test(file.type || "")) return file;
  try {
    const blob = await prepPhoto(file);
    return new File([blob], (file.name || "photo").replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
  } catch (_) { return file; }
}


async function req(method, path, body) {
  try {
    checkAuthTokens();
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: getAuthHeaders(),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      localStorage.removeItem("id_token");
      localStorage.removeItem("access_token");
      localStorage.removeItem("user_id");
      throw new ApiError("TokenExpired", "Your session has expired. Please sign in again.");
    }
    if (!res.ok) {
      throw new ApiError(data?.code || "ServerError", data?.detail || data?.message || `Request failed (${res.status})`);
    }
    return data;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError("ServerError", error.message || "Request failed");
  }
}

async function uploadReq(path, file) {
  try {
    checkAuthTokens();
    const headers = getAuthHeaders();
    delete headers["Content-Type"]; // let the browser set the multipart boundary itself
    const form = new FormData();
    form.append("file", file);
    const res = await fetch(`${BASE}${path}`, { method: "POST", headers, body: form });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      localStorage.removeItem("id_token"); localStorage.removeItem("access_token"); localStorage.removeItem("user_id");
      throw new ApiError("TokenExpired", "Your session has expired. Please sign in again.");
    }
    if (!res.ok) throw new ApiError(data?.code || "ServerError", data?.detail || `Upload failed (${res.status})`);
    return data;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError("ServerError", error.message || "Upload failed");
  }
}

// Sent in small pieces so no proxy or load balancer in front of the API can answer "413 Request Entity Too Large".
const PIECE = 700 * 1024;
async function uploadVideoInPieces(file, onProgress) {
  if (file.size <= PIECE) return uploadReq("/social-publish/uploads/video", file);
  const id = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`).replace(/[^A-Za-z0-9-]/g, "");
  const total = Math.ceil(file.size / PIECE);
  let next = 0, done = 0, failed = null;
  const worker = async () => {
    while (!failed) {
      const i = next++;
      if (i >= total) return;
      try {
        for (let attempt = 0; ; attempt++) {
          try { await uploadReq(`/social-publish/uploads/video/part?upload_id=${id}&index=${i}`, file.slice(i * PIECE, (i + 1) * PIECE)); break; }
          catch (e) { if (attempt >= 2 || e.code === "TokenExpired") throw e; }
        }
        done++; if (onProgress) onProgress(done / total);
      } catch (e) { failed = e; }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  if (failed) throw failed;
  return req("POST", "/social-publish/uploads/video/complete", { upload_id: id, parts: total });
}

export const socialPublishApi = {
  /** Connections of whoever is being shown: the signed-in user, or (admin in a customer's app) that customer, read-only. */
  statusForView: () => (getActAs() ? adminAeoApi.socialStatus(getActAs()) : req("GET", "/social-publish/status")),
  status: () => req("GET", "/social-publish/status"),
  /** @param {'meta'|'linkedin'|'google_business'|'youtube'} platform - "meta" covers both Facebook + Instagram in one OAuth flow */
  connect: (platform) => (getActAs() ? adminAeoApi.socialConnect(getActAs(), platform) : req("GET", `/social-publish/${platform}/connect`)),
  /** Asks the platform whether the saved connection still works (clears a "Reconnect" that was a false alarm). */
  recheck: (platform) => (getActAs() ? adminAeoApi.socialRecheck(getActAs(), platform) : req("POST", `/social-publish/${platform}/recheck`)),
  disconnect: (platform) => (getActAs() ? adminAeoApi.socialDisconnect(getActAs(), platform) : req("POST", `/social-publish/${platform}/disconnect`)),
  /** @param {File} file - a browser File object, e.g. from an <input type="file"> */
  uploadMedia: async (file) => uploadReq("/social-publish/uploads", await shrunk(file)),
  uploadVideo: (file, onProgress) => uploadVideoInPieces(file, onProgress),
  /** @param {string} imageUrl, @param {boolean} force - force=true overrides the "still used by a published post" safety check */
  deleteUploadedImage: (imageUrl, force = false) => req("DELETE", `/social-publish/uploads?image_url=${encodeURIComponent(imageUrl)}${force ? '&force=true' : ''}`),
  /** @param {object} payload - {poster_id?, image_url?, caption, platforms: [...], cta_url?} — exactly one of poster_id/image_url */
  publish: (payload) => req("POST", "/social-publish/publish", payload),
  /** @param {object} payload - {poster_id?, image_url?, day_date, caption, platforms: [...facebook/instagram only], scheduled_time, cta_url?} */
  schedule: (payload) => req("POST", "/social-publish/schedule", payload),
  listScheduled: () => req("GET", "/social-publish/scheduled"),
  /** replaced: the post was published now or given a new time instead, so the Activity Log does not show a cancellation */
  cancelScheduled: (scheduleId, replaced = false) => req("DELETE", `/social-publish/scheduled/${encodeURIComponent(scheduleId)}${replaced ? '?replaced=true' : ''}`),
  retryScheduled: (scheduleId) => req("POST", `/social-publish/scheduled/${encodeURIComponent(scheduleId)}/retry`),

  // ── Page connection invitations ──────────────────────────────────────────
  // Meta direct connections use the server-backed Page picker. The other
  // connect groups can still be sent to an external page administrator.
  /** @param {object} payload - {connect_group: 'meta'|'linkedin'|'google_business'|'youtube', label?} */
  createInvite: (payload) => req("POST", "/social-publish/invites", payload),
  listInvites: () => req("GET", "/social-publish/invites"),
};

/**
 * The approving page admin may have no account on this platform at all —
 * every call here is deliberately unauthenticated, no token check, no
 * redirect-on-401 behavior (there's no session to expire). Used only by
 * ConnectPageApprovalPage.js.
 */
async function publicReq(method, path, body) {
  try {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(data?.code || "ServerError", data?.detail || data?.message || `Request failed (${res.status})`);
    }
    return data;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError("ServerError", error.message || "Request failed");
  }
}

export const invitesApi = {
  /** Returns {stage: 'pending'|'pick_page'|'approved'|'expired'|'cancelled', ...} — shape varies by stage, see backend docstring */
  getStatus: (inviteToken) => publicReq("GET", `/social-publish/invites/${encodeURIComponent(inviteToken)}`),
  getConnectUrl: (inviteToken, connectGroup) => publicReq("GET", `/social-publish/invites/${encodeURIComponent(inviteToken)}/${connectGroup}/connect`),
  selectPage: (inviteToken, pageId) => publicReq("POST", `/social-publish/invites/${encodeURIComponent(inviteToken)}/select-page`, { page_id: pageId }),
};
