import React, { createContext, useContext, useReducer, useCallback, useEffect, useRef } from 'react';
import { getUserInfo } from '../api/authApi';

const AuthCtx = createContext(null);

/*
  authScreen: 'landing' | 'signup' | 'signup-verify' | 'login' | 'login-verify' | 'forgot-password' | null (= authenticated)
*/
const init = {
  authScreen:   'landing',  // start on the marketing landing page
  user:         null,       // { name, email } once authenticated
  pendingEmail: '',         // email waiting for verification
  pendingName:  '',         // name of user being verified
  pendingPassword: '',      // password of user being verified
  invited:      false,      // arrived from a team-invitation email: shows the set-your-password instructions
};

// Each sign-in screen has its own address, so it can be linked to and bookmarked.
const SCREEN_PATH = { login: '/login', 'login-verify': '/login', 'forgot-password': '/reset', signup: '/signup', 'signup-verify': '/signup' };
const PATH_SCREEN = { '/login': 'login', '/reset': 'forgot-password', '/signup': 'signup' };
const pathForScreen = (screen) => SCREEN_PATH[screen] || '/';
function screenFromPath() {
  if (typeof window === 'undefined') return null;
  return PATH_SCREEN[window.location.pathname.replace(/\/+$/, '')] || null;
}

function isTokenExpired(token) {
  if (!token) return true;

  try {
    const payload = token.split('.')[1];
    if (!payload) return false;

    const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
    const decoded = JSON.parse(atob(normalized));
    if (typeof decoded.exp !== 'number') return false;
    return Date.now() >= decoded.exp * 1000;
  } catch {
    return false;
  }
}

function getStoredUser() {
  if (typeof window === 'undefined') return null;

  try {
    const value = localStorage.getItem('user');
    return value ? JSON.parse(value) : null;
  } catch {
    return null;
  }
}

// The blog page is outside the app. Its "Log in" / "Get free audit" buttons go to the home page and leave a note here
// saying which screen to open, so the visitor lands straight on log in or sign up.
const OPEN_SCREEN_KEY = 'aeo:open-screen';
const OPENABLE_SCREENS = new Set(['login', 'signup']);

export function openAuthScreen(screen) {
  try { sessionStorage.setItem(OPEN_SCREEN_KEY, screen); } catch { /* storage blocked: the home page opens instead */ }
  window.location.assign('/');
}

function screenToOpen() {
  try {
    const screen = sessionStorage.getItem(OPEN_SCREEN_KEY);
    return OPENABLE_SCREENS.has(screen) ? screen : null;
  } catch {
    return null;
  }
}

// The button in a team-invitation email opens /?invite=<email>: straight to choosing a password for that email.
function readInvite() {
  try {
    const email = (new URLSearchParams(window.location.search).get('invite') || '').trim().toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '';
  } catch {
    return '';
  }
}

function getInitialAuthState() {
  if (typeof window === 'undefined') return { ...init };

  const idToken = localStorage.getItem('id_token');
  const accessToken = localStorage.getItem('access_token');
  const userId = localStorage.getItem('user_id');
  const usableToken = [idToken, accessToken].find(token => token && !isTokenExpired(token));
  const hasValidSession = !!usableToken && !!userId;

  const invite = hasValidSession ? '' : readInvite();
  if (invite) { try { window.history.replaceState({}, '', window.location.pathname); } catch { /* keep the address as is */ } }
  return {
    ...init,
    ...(invite ? { invited: true, pendingEmail: invite } : {}),
    authScreen: hasValidSession ? null : (invite ? 'forgot-password' : (screenFromPath() || screenToOpen() || 'landing')),
    user: hasValidSession ? getStoredUser() : null,
  };
}

function reducer(s, a) {
  switch (a.type) {
    case 'GO_SCREEN':       return { ...s, authScreen: a.screen };
    // Browser Back / Forward between the home page and the sign-in screens. Ignored once signed in.
    case 'HISTORY_SCREEN':  return s.authScreen === null || s.authScreen === a.screen ? s : { ...s, authScreen: a.screen };
    case 'SET_PENDING':     return { ...s, pendingEmail: a.email, pendingName: a.name ?? s.pendingName, pendingPassword: a.password ?? s.pendingPassword };
    case 'AUTHENTICATED':   return { ...s, authScreen: null, user: a.user };
    case 'LOGOUT':          return { ...init, authScreen: 'landing' };
    default: return s;
  }
}

export function AuthProvider({ children }) {
  const [auth, dispatch] = useReducer(reducer, undefined, getInitialAuthState);

  // A signed-in visitor who opens /login or /reset goes to the app: show the plain address.
  useEffect(() => {
    if (auth.authScreen === null && screenFromPath()) { try { window.history.replaceState({}, '', '/'); } catch { /* keep the address as is */ } }
  }, []);

  // Removed only after the first render: React may run getInitialAuthState twice in development.
  useEffect(() => { try { sessionStorage.removeItem(OPEN_SCREEN_KEY); } catch { /* nothing to clear */ } }, []);

  // Each sign-in screen (log in, sign up, verify, ...) gets its own browser history entry, so Back returns to the
  // page or screen the visitor came from instead of only changing the address. Entries without a screen are the
  // home page and its tabs.
  const screenRef = useRef(auth.authScreen);
  useEffect(() => { screenRef.current = auth.authScreen; }, [auth.authScreen]);
  useEffect(() => {
    if (screenRef.current) window.history.replaceState({ authScreen: screenRef.current }, '');
    const onBackOrForward = (e) => dispatch({ type: 'HISTORY_SCREEN', screen: e.state?.authScreen || 'landing' });
    window.addEventListener('popstate', onBackOrForward);
    return () => window.removeEventListener('popstate', onBackOrForward);
  }, []);

  const persistUser = useCallback((user) => {
    if (typeof window === 'undefined') return;

    if (user) {
      localStorage.setItem('user', JSON.stringify(user));
    } else {
      localStorage.removeItem('user');
    }
  }, []);

  const clearSessionStorage = useCallback(() => {
    if (typeof window === 'undefined') return;

    localStorage.removeItem('id_token');
    localStorage.removeItem('access_token');
    localStorage.removeItem('user_id');
    localStorage.removeItem('user');
  }, []);

  const goScreen     = useCallback(screen => {
    if (screen && screen !== screenRef.current && typeof window !== 'undefined') {
      window.history.pushState({ authScreen: screen }, '', pathForScreen(screen));
    }
    screenRef.current = screen;
    dispatch({ type: 'GO_SCREEN', screen });
  }, []);
  const setPending   = useCallback((email, name, password) => dispatch({ type: 'SET_PENDING', email, name, password }), []);
  const login        = useCallback(user => {
    persistUser(user);
    if (screenFromPath()) { try { window.history.replaceState({}, '', '/'); } catch { /* keep the address as is */ } }
    dispatch({ type: 'AUTHENTICATED', user });
  }, [persistUser]);
  const logout       = useCallback(() => {
    clearSessionStorage();
    persistUser(null);
    if (screenFromPath()) { try { window.history.replaceState({}, '', '/'); } catch { /* keep the address as is */ } }
    dispatch({ type: 'LOGOUT' });
  }, [clearSessionStorage, persistUser]);

  useEffect(() => {
    const restoreSession = async () => {
      if (typeof window === 'undefined') return;

      const idToken = localStorage.getItem('id_token');
      const accessToken = localStorage.getItem('access_token');
      const userId = localStorage.getItem('user_id');

      if (!idToken && !accessToken) return;
      const usableToken = [idToken, accessToken].find(token => token && !isTokenExpired(token));
      if (!userId || !usableToken) {
        logout();
        return;
      }

      const storedUser = getStoredUser();
      if (storedUser) {
        login(storedUser);
        return;
      }

      try {
        const data = await getUserInfo();
        const userData = data?.email
          ? { email: data.email, name: data.name || data.full_name || data.sub, ...data }
          : null;

        if (userData) {
          login(userData);
        }
      } catch {
        if (storedUser) {
          login(storedUser);
        } else {
          logout();
        }
      }
    };

    restoreSession();
  }, [login, logout]);

  return (
    <AuthCtx.Provider value={{ auth, goScreen, setPending, login, logout }}>
      {children}
    </AuthCtx.Provider>
  );
}

export const useAuth = () => {
  const c = useContext(AuthCtx);
  if (!c) throw new Error('useAuth must be inside AuthProvider');
  return c;
};
