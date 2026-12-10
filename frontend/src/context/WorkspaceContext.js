import React, { createContext, useContext, useState, useCallback, useEffect, useMemo } from 'react';
import { workspaceApi } from '../api/workspaceApi';
import { usePayment } from './PaymentContext';
import {
  setActiveWorkspace, rememberedWorkspace, rememberWorkspace, rememberMultiDomain, knownMultiDomain,
} from '../utils/workspace';

const Ctx = createContext(null);
const uidOf = () => { try { return localStorage.getItem('user_id') || ''; } catch { return ''; } };
const EMPTY = { loaded: false, items: [], multi: false, slotsTotal: 1, plan: '' };

/**
 * The customer's domains. Only an account with several domains (the Agency plan) ever sees a domain screen;
 * everyone else works on their own single domain exactly as before.
 */
export function WorkspaceProvider({ children }) {
  const { plan, checking } = usePayment();
  const uid = uidOf();
  const [data, setData] = useState(EMPTY);
  const [activeId, setActiveId] = useState('');
  const [picking, setPicking] = useState(false);       // the customer opened the domain list to switch

  const apply = useCallback((d) => {
    const items = d.workspaces || [];
    const multi = !!d.multi_domain;
    setData({ loaded: true, items, multi, slotsTotal: d.slots_total || 1, plan: d.plan || '' });
    rememberMultiDomain(uid, multi);
    setActiveId((cur) => {
      let next = '';
      if (multi) {
        const usable = (id) => items.some(w => w.id === id && w.status !== 'archived');
        next = usable(cur) ? cur : (usable(rememberedWorkspace(uid)) ? rememberedWorkspace(uid) : '');
      }
      setActiveWorkspace(next);
      return next;
    });
  }, [uid]);

  const load = useCallback(async () => {
    try { apply(await workspaceApi.list()); }
    catch { setData(d => ({ ...d, loaded: true })); }      // fail open: an account that cannot be checked works on its own domain
  }, [apply]);

  // Once on load, and again when the plan changes (right after paying for Agency the domain screen has to appear).
  useEffect(() => { if (!checking) load(); }, [load, plan, checking]);
  // Never leave one account's domain selected for the next person who signs in on this browser.
  useEffect(() => () => setActiveWorkspace(''), []);

  const select = useCallback((id) => {
    setActiveWorkspace(id);
    rememberWorkspace(uid, id);
    setActiveId(id);
    setPicking(false);
  }, [uid]);

  const add = useCallback(async (domain, name, country, email) => {
    const r = await workspaceApi.add(domain, name, country, email);
    apply(r);
    return r.workspace;
  }, [apply]);

  const update = useCallback(async (id, patch) => {
    const r = await workspaceApi.update(id, patch);
    apply(r);
    return r.workspace;
  }, [apply]);

  const value = useMemo(() => {
    const active = data.items.find(w => w.id === activeId) || null;
    return {
      ...data, activeId, active, picking,
      needsPick: data.loaded && data.multi && (!active || picking),
      waiting: !data.loaded && knownMultiDomain(uid),
      select, add, update, reload: load,
      openPicker: () => setPicking(true), closePicker: () => setPicking(false),
    };
  }, [data, activeId, picking, uid, select, add, update, load]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWorkspaces() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useWorkspaces must be used within a WorkspaceProvider');
  return ctx;
}
