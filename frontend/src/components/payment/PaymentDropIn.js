import { useRef, useEffect } from 'react';
import { init, createElement } from '@airwallex/components-sdk';
import { AIRWALLEX_ENV } from '../../api/config';

// Previously this had its OWN local `const AIRWALLEX_ENV = 'demo'`, completely
// separate from and ignoring src/api/config.js's shared value ("prod") — the
// SDK was initializing in sandbox mode while the backend (almost certainly
// configured for prod Airwallex credentials in a real deployment) creates
// PaymentIntents whose client_secret only works in ITS environment. That
// mismatch is exactly what produces Airwallex's "Access denied,
// authentication failed" error — the two sides were never in the same
// environment to begin with.

/** Plans renew automatically, so the card is saved by default: Airwallex's "Save my card for future payments" box starts
 *  ticked and the consent is for scheduled charges by us. The one-time Starter Pass never renews, so it saves nothing. */
export const cardSaveOptions = (saveCard, customerId) => (saveCard
  // Airwallex only saves the card when the Drop-in is told WHICH customer it belongs to (customer_id): without it
  // autoSaveCardForFuturePayments does nothing, no consent is created and the plan can never renew.
  ? { autoSaveCardForFuturePayments: true, ...(customerId ? { customer_id: customerId } : {}), payment_consent: { next_triggered_by: 'merchant', merchant_trigger_reason: 'scheduled', three_ds_action: 'SKIP_3DS', skip_3ds: true } }
  : { autoSaveCardForFuturePayments: false });

/**
 * Mounts an Airwallex Drop-in element for a given PaymentIntent. Pure
 * SDK-mounting concern only — the parent owns the intent/stage state
 * machine (see BillingPage.js and CheckoutPage.js, which both need this but
 * drive their own surrounding UI/flow differently).
 */
export function PaymentDropIn({ intent, onSuccess, onError, onCancel, saveCard = true }) {
  const containerRef = useRef(null);
  const elementRef = useRef(null);

  useEffect(() => {
    if (!intent || !containerRef.current) return;
    let cancelled = false;

    (async () => {
      try {
        await init({ env: AIRWALLEX_ENV, enabledElements: ['payments'] });
        if (cancelled) return;
        const element = await createElement('dropIn', {
          intent_id: intent.payment_intent_id,
          client_secret: intent.client_secret,
          currency: intent.currency,
          ...cardSaveOptions(saveCard, intent.customer_id),
        });
        if (cancelled) return;
        elementRef.current = element;
        element.mount(containerRef.current);

        element.on('success', () => onSuccess?.());
        element.on('error', (evt) => {
          const msg = evt?.detail?.error?.message || 'Payment failed.';
          // Issuer response 93 ("violation of law"): the bank wants its own verification (3D Secure / OTP) for this card.
          onError?.(/violation of law|\b93\b/i.test(msg)
            ? "Your bank declined this payment and asked for extra verification. Please try again and complete the bank's verification (OTP) when it appears. If it keeps failing, ask your bank to allow online/international card payments, or use another card."
            : msg);
        });
        element.on('cancel', () => onCancel?.());
      } catch (e) {
        onError?.(e.message || 'Could not load the payment form.');
      }
    })();

    return () => {
      cancelled = true;
      elementRef.current?.destroy?.();
    };
    // eslint-disable-next-line
  }, [intent]);

  return <div ref={containerRef} style={{ minHeight: 240 }} />;
}
