import React, { createContext, useContext, useMemo } from 'react';

/**
 * Who is signed in, relative to the account they work in. A team member (employee) works inside the account of the
 * registered user who invited them (their parent): everything is shared, but billing, the team list and the company
 * profile belong to the owner.
 */
const AccountContext = createContext({ isEmployee: false, parentId: null });

export function AccountProvider({ profile, children }) {
  const value = useMemo(() => ({ isEmployee: !!profile?.is_employee, parentId: profile?.parent_id || null }), [profile]);
  return <AccountContext.Provider value={value}>{children}</AccountContext.Provider>;
}

export const useAccount = () => useContext(AccountContext);
