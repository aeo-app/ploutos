import { useState } from 'react';
import { paymentApi } from '../../api/paymentApi';
import { withTokenExpiry } from '../../api/authApi';
import { setCurrency } from '../../utils/currency';

/** Changes the currency of a pricing screen. The old prices stay on screen, locked, until the new ones have arrived. */
export function useCurrencySwitch(catalog, setCatalog, authCtx) {
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');

  const change = async (code) => {
    if (pending || code === catalog?.currency) return;
    setPending(code);
    setError('');
    try {
      setCatalog(await withTokenExpiry(paymentApi.getPlans(code), authCtx));
      setCurrency(code);
    } catch (e) {
      if (e?.code !== 'TokenExpired') setError(`Could not load the ${code} prices. Please try again.`);
    } finally {
      setPending('');
    }
  };

  return { currency: pending || catalog?.currency, switching: !!pending, change, error };
}
