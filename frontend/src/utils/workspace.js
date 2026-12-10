// The domain (workspace) the signed-in customer is working on. An Agency account manages up to 4 domains, each with its
// own dashboard and data. The id travels to the server in the X-Workspace-ID header (see getAuthHeaders in api/seoApi.js).
// The first domain is the account's own id, which needs no header, so single-domain accounts behave exactly as before.
let _active = '';

export const getActiveWorkspace = () => _active;
export const setActiveWorkspace = (id) => { _active = id || ''; };

/** Suffix for browser-storage keys that belong to one domain (empty for the first domain, so its keys are unchanged). */
export const workspaceScope = () => (_active && _active.includes('::ws') ? `:${_active}` : '');

const lastKey = (userId) => `aeo_workspace:${userId}`;
const multiKey = (userId) => `aeo_multi_domain:${userId}`;
const read = (k) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };
const write = (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch { /* storage blocked: the choice is just not remembered */ } };

export const rememberedWorkspace = (userId) => read(lastKey(userId));
export const rememberWorkspace = (userId, id) => write(lastKey(userId), id);
/** Known from the last visit, so the app can wait for the domain list instead of flashing the wrong dashboard. */
export const knownMultiDomain = (userId) => read(multiKey(userId)) === '1';
export const rememberMultiDomain = (userId, yes) => write(multiKey(userId), yes ? '1' : '');
