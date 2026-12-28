import React, { useState, useEffect, useMemo, useRef } from 'react';
import { adminApi, adminAeoApi } from '../api/adminApi';
import { withTokenExpiry } from '../api/authApi';
import { useAuth } from '../context/AuthContext';
import { Card, Badge, SectionHeader, Empty, ErrorCard, SkeletonCard, StatTile } from '../components/ui/UI';
import { CanvaReelsCard } from './adminAeo/CanvaReelsCard';
import s from './AdminDashboardPage.module.css';

/**
 * The Admin nav's landing page — every registered normal user in one sortable
 * table, with a search box that filters by company name, user name or email.
 * This is read-only navigation: clicking a user hands off to the Calendars
 * or Blogs page (via onSelectUser) rather than editing anything here.
 */
export function AdminDashboardPage({ onSelectUser, onReview }) {
  const { goScreen, logout } = useAuth();
  const authCtx = { goScreen, logout };

  const [users, setUsers] = useState(null);
  const [error, setError] = useState(null);
  const [query, setQuery] = useState('');
  const [plan, setPlan] = useState('all');          // all | paid | free
  const [attention, setAttention] = useState([]);
  const [toDelete, setToDelete] = useState(null);      // the user the admin is being asked to confirm deleting
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState(null);
  const [notice, setNotice] = useState(null);
  const cancelRef = useRef(null);

  const askDelete = (u) => { setDeleteError(null); setToDelete(u); };
  const closeDelete = () => { if (!deleting) { setToDelete(null); setDeleteError(null); } };
  const confirmDelete = async () => {
    if (!toDelete || deleting) return;
    setDeleting(true); setDeleteError(null);
    try {
      await withTokenExpiry(adminApi.deleteUser(toDelete.user_id), authCtx);
      setUsers(list => (list || []).filter(x => x.user_id !== toDelete.user_id));
      setAttention(list => list.filter(x => x.user_id !== toDelete.user_id));
      setNotice(`${toDelete.company_name || toDelete.email || 'The user'} and all their data were permanently deleted.`);
      setToDelete(null);
    } catch (e) {
      if (e?.code !== 'TokenExpired') setDeleteError(e.message || 'Could not delete this user. Please try again.');
    } finally { setDeleting(false); }
  };
  useEffect(() => {
    if (!toDelete) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') closeDelete(); };
    document.addEventListener('keydown', onKey);
    if (cancelRef.current) cancelRef.current.focus();
    return () => document.removeEventListener('keydown', onKey);
    // eslint-disable-next-line
  }, [toDelete, deleting]);

  useEffect(() => {
    withTokenExpiry(adminApi.listUsers(), authCtx)
      .then(d => setUsers(d?.users || []))
      .catch(e => { if (e?.code !== 'TokenExpired') setError(e.message || 'Could not load users.'); });
    // eslint-disable-next-line
  }, []);

  useEffect(() => {
    withTokenExpiry(adminAeoApi.overview(), authCtx)
      .then(d => setAttention((d?.users || []).filter(u => u.blog_requests > 0)))
      .catch(() => {});
    // eslint-disable-next-line
  }, []);

  const filtered = useMemo(() => {
    if (!users) return [];
    const q = query.trim().toLowerCase();
    return users.filter(u =>
      (plan === 'all' || (plan === 'paid') === !!u?.is_paid) &&
      (!q ||
        (u?.company_name || '').toLowerCase().includes(q) ||
        (u?.full_name || '').toLowerCase().includes(q) ||
        (u?.email || '').toLowerCase().includes(q))
    );
  }, [users, query, plan]);

  // One table, sortable by clicking a column heading. Company is the default order.
  const [sort, setSort] = useState({ key: 'company', dir: 1 });
  const rows = useMemo(() => {
    const val = {
      company: u => (u?.company_name || '').toLowerCase(),
      name: u => (u?.full_name || u?.email || '').toLowerCase(),
      email: u => (u?.email || '').toLowerCase(),
      site: u => (u?.domain || '').toLowerCase(),
      plan: u => (u?.is_paid ? 0 : 1),
      nextPayment: u => (u?.is_paid && u?.next_payment_date ? u.next_payment_date : ''),
      joined: u => u?.created_at || '',
    }[sort.key];
    return [...filtered].sort((x, y) => {
      const a = val(x), b = val(y);
      // Customers without a company go last when sorting by company.
      if (sort.key === 'company' && (!a || !b) && a !== b) return a ? -1 : 1;
      return (a < b ? -1 : a > b ? 1 : (x?.full_name || '').localeCompare(y?.full_name || '')) * sort.dir;
    });
  }, [filtered, sort]);
  const th = (key, label) => (
    <th scope="col" aria-sort={sort.key === key ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className={s.thBtn} onClick={() => setSort(o => ({ key, dir: o.key === key ? -o.dir : 1 }))}>
        {label}<span aria-hidden="true">{sort.key === key ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''}</span>
      </button>
    </th>
  );
  const joinedOf = (iso) => { const d = new Date(iso); return iso && !isNaN(d) ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—'; };
  // Next payment = the date the plan is paid until.
  const nextPaymentOf = (u) => (u?.is_paid && u?.next_payment_date) ? joinedOf(u.next_payment_date) : <span className={s.muted}>—</span>;

  const totalUsers = users?.length || 0;
  const totalCompanies = useMemo(() => new Set((users || []).map(u => u?.company_name).filter(Boolean)).size, [users]);
  const totalFree = (users?.length || 0) - (users || []).filter(u => u?.is_paid).length;
  const totalPaid = useMemo(() => (users || []).filter(u => u?.is_paid).length, [users]);

  return (
    <div className={s.page}>
      <SectionHeader title="Admin Dashboard" subtitle="Every registered customer in one table. Click a heading to sort, or a row to review and manage their content." />

      {error && <ErrorCard message={error} />}
      {!users && !error && <SkeletonCard rows={4} />}

      {users && (
        <>
          <div className={s.statsRow}>
            <StatTile icon="🏢" label="Companies" value={totalCompanies} />
            <StatTile icon="👤" label="Registered users" value={totalUsers} />
            <StatTile icon="💳" label="Paid accounts" value={totalPaid} color="var(--c-success)" />
          </div>

          <CanvaReelsCard />

          {attention.length > 0 && (
            <Card className={s.companyCard} style={{ marginBottom: 16, borderColor: '#fde68a' }}>
              <div className={s.companyCardHead}>Blog reviews requested by customers</div>
              {attention.map(u => (
                <button key={u.user_id} type="button" className={s.userRow} onClick={() => onReview?.(u)}>
                  <div><div className={s.userName}>{u.company_name || u.email}</div><div className={s.userEmail}>{u.domain}</div></div>
                  <div className={s.userMeta}><Badge variant="warning">{u.blog_requests} to review</Badge></div>
                </button>
              ))}
            </Card>
          )}

          {notice && <div className={s.noticeOk} role="status">{notice} <button type="button" className={s.noticeX} onClick={() => setNotice(null)} aria-label="Dismiss">×</button></div>}

          <input
            className={s.searchInput}
            placeholder="Search by company, user name or email…"
            value={query}
            onChange={e => setQuery(e.target.value)}
          />

          <div className={s.planTabs} role="group" aria-label="Filter by plan">
            {[['all', 'All', totalUsers], ['paid', 'Paid', totalPaid], ['free', 'Free', totalFree]].map(([id, label, n]) => (
              <button key={id} type="button" aria-pressed={plan === id} data-testid={`plan-${id}`} className={`${s.planTab} ${plan === id ? s.planTabOn : ''}`} onClick={() => setPlan(id)}>{label} <span>{n}</span></button>
            ))}
          </div>

          {rows.length === 0 ? (
            <Empty icon="🔍" title="No matches" body="No company or user matches that search." />
          ) : (
            <Card className={s.tableCard}>
              <div className={s.tableCount}>{rows.length} of {totalUsers} {totalUsers === 1 ? 'user' : 'users'}</div>
              <div className={s.tableWrap}>
                <table className={s.table} data-testid="users-table">
                  <thead>
                    <tr>{th('company', 'Company')}{th('name', 'User')}{th('email', 'Email')}{th('site', 'Website')}{th('plan', 'Plan')}{th('nextPayment', 'Next payment')}{th('joined', 'Joined')}<th scope="col" className={s.thPlain}>Role</th><th scope="col" className={s.thPlain}><span className={s.srOnly}>Open</span></th></tr>
                  </thead>
                  <tbody>
                    {rows.map(u => (
                      <tr key={u?.user_id} className={s.tr} onClick={() => u?.user_id && onSelectUser?.(u)}>
                        <td className={s.tdStrong}>{u?.company_name || <span className={s.muted}>(no company set)</span>}</td>
                        <td>{u?.full_name || <span className={s.muted}>—</span>}</td>
                        <td className={s.tdEmail}>{u?.email || '—'}</td>
                        <td>{u?.domain || <span className={s.muted}>—</span>}</td>
                        <td><Badge variant={u?.is_paid ? 'success' : 'warning'}>{u?.is_paid ? 'Paid' : 'Free'}</Badge></td>
                        <td className={s.tdNowrap}>{nextPaymentOf(u)}</td>
                        <td className={s.tdNowrap}>{joinedOf(u?.created_at)}</td>
                        <td>{u?.is_admin ? <Badge variant="brand">Admin</Badge> : <span className={s.muted}>User</span>}</td>
                        <td className={s.tdAct}>
                          <button type="button" className={s.openBtn} onClick={e => { e.stopPropagation(); u?.user_id && onSelectUser?.(u); }} aria-label={`Open ${u?.company_name || u?.email || 'user'}`}>Open →</button>
                          <button type="button" className={s.deleteBtn} data-testid="delete-user" disabled={!!u?.is_admin}
                            title={u?.is_admin ? 'Remove this user’s admin access first to delete them' : 'Permanently delete this user and all their data'}
                            onClick={e => { e.stopPropagation(); u?.user_id && askDelete(u); }} aria-label={`Delete ${u?.company_name || u?.email || 'user'}`}>Delete</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      )}
      {toDelete && (
        <div className={s.modalBack} onMouseDown={e => { if (e.target === e.currentTarget) closeDelete(); }}>
          <div className={s.modal} role="alertdialog" aria-modal="true" aria-labelledby="del-title" aria-describedby="del-body" data-testid="delete-dialog">
            <div className={s.modalIcon} aria-hidden="true">⚠</div>
            <h2 id="del-title" className={s.modalTitle}>Permanently delete this user?</h2>
            <p className={s.modalWho}><b>{toDelete.company_name || '(no company set)'}</b><br />{toDelete.full_name ? `${toDelete.full_name} · ` : ''}{toDelete.email}</p>
            <div id="del-body" className={s.modalBody}>
              <p><b>This action is permanent and cannot be undone.</b> Selecting Continue will immediately delete:</p>
              <ul>
                <li>all of this user’s records and data in the database (analyses, calendars, blogs, posters, brand kit, social connections, scheduled posts, payments and billing history)</li>
                <li>all of their images, videos and other files stored in S3</li>
                <li>their sign-in account in AWS Cognito, so they can no longer log in</li>
              </ul>
              <p>Any plan they have paid for is lost and nothing can be recovered afterwards.</p>
            </div>
            {deleteError && <div className={s.modalErr} role="alert">{deleteError}</div>}
            <div className={s.modalBtns}>
              <button type="button" ref={cancelRef} className={s.modalCancel} onClick={closeDelete} disabled={deleting}>Cancel</button>
              <button type="button" className={s.modalContinue} data-testid="delete-continue" onClick={confirmDelete} disabled={deleting}>{deleting ? 'Deleting…' : 'Continue'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
