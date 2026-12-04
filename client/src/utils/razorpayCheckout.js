const RAZORPAY_CHECKOUT_SCRIPT_URL = 'https://checkout.razorpay.com/v1/checkout.js';

let scriptLoadPromise = null;
let checkoutOpenerOverride = null;

/**
 * Allows automated frontend unit/SSR tests to stub Razorpay Checkout modal behavior
 * cleanly without mutating global browser state.
 */
export function setRazorpayCheckoutOpener(mockFn) {
  checkoutOpenerOverride = mockFn || null;
}

export function loadRazorpayCheckoutScript() {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('Razorpay Checkout is only available in browser environments.'));
  }

  if (typeof window.Razorpay === 'function') {
    return Promise.resolve(window.Razorpay);
  }

  if (scriptLoadPromise) {
    return scriptLoadPromise;
  }

  scriptLoadPromise = new Promise((resolve, reject) => {
    const existingScript = document.querySelector(
      `script[src="${RAZORPAY_CHECKOUT_SCRIPT_URL}"]`
    );

    if (existingScript) {
      if (typeof window.Razorpay === 'function') {
        resolve(window.Razorpay);
        return;
      }
      existingScript.addEventListener('load', () => {
        if (typeof window.Razorpay === 'function') {
          resolve(window.Razorpay);
        } else {
          scriptLoadPromise = null;
          reject(new Error('Razorpay SDK loaded without initializing window.Razorpay.'));
        }
      });
      existingScript.addEventListener('error', () => {
        scriptLoadPromise = null;
        reject(new Error('Failed to load Razorpay Checkout script. Check your network connection.'));
      });
      return;
    }

    const script = document.createElement('script');
    script.src = RAZORPAY_CHECKOUT_SCRIPT_URL;
    script.async = true;
    script.onload = () => {
      if (typeof window.Razorpay === 'function') {
        resolve(window.Razorpay);
      } else {
        scriptLoadPromise = null;
        reject(new Error('Razorpay SDK loaded without initializing window.Razorpay.'));
      }
    };
    script.onerror = () => {
      scriptLoadPromise = null;
      reject(new Error('Failed to load Razorpay Checkout script. Check your network connection.'));
    };

    document.body.appendChild(script);
  });

  return scriptLoadPromise;
}

/**
 * Open Razorpay Subscription Checkout modal and resolve cleanly with outcome:
 * - { status: 'authorized', payload: { razorpay_payment_id, razorpay_subscription_id, razorpay_signature } }
 * - { status: 'dismissed' }
 * - { status: 'failed', error }
 */
export async function openRazorpaySubscriptionCheckout({
  keyId,
  subscriptionId,
  planName,
  billingCycle,
  prefill = {}
}) {
  if (checkoutOpenerOverride) {
    return checkoutOpenerOverride({
      keyId,
      subscriptionId,
      planName,
      billingCycle,
      prefill
    });
  }

  const RazorpayConstructor = await loadRazorpayCheckoutScript();

  return new Promise((resolve) => {
    let settled = false;
    const settleOnce = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const options = {
      key: keyId,
      subscription_id: subscriptionId,
      name: 'LINKORA',
      description: `${planName} Plan (${billingCycle === 'annual' ? 'Annual' : 'Monthly'} Subscription)`,
      theme: {
        color: '#10B981'
      },
      prefill: {
        ...(prefill.name ? { name: prefill.name } : {}),
        ...(prefill.email ? { email: prefill.email } : {})
      },
      handler: (response) => {
        settleOnce({
          status: 'authorized',
          payload: {
            razorpay_payment_id: response?.razorpay_payment_id,
            razorpay_subscription_id: response?.razorpay_subscription_id || subscriptionId,
            razorpay_signature: response?.razorpay_signature
          }
        });
      },
      modal: {
        ondismiss: () => {
          settleOnce({ status: 'dismissed' });
        }
      }
    };

    const rzp = new RazorpayConstructor(options);
    if (typeof rzp.on === 'function') {
      rzp.on('payment.failed', (failureEvent) => {
        const errInfo = failureEvent?.error || {};
        settleOnce({
          status: 'failed',
          error: {
            code: errInfo.code || 'RAZORPAY_PAYMENT_FAILED',
            description:
              errInfo.description ||
              errInfo.reason ||
              'Payment could not be completed in Razorpay Checkout.'
          }
        });
      });
    }

    rzp.open();
  });
}

/**
 * Open Razorpay One-Time Order Checkout modal for add-on image credit packages.
 * Resolves with:
 * - { status: 'paid', payload: { razorpay_payment_id, razorpay_order_id, razorpay_signature } }
 * - { status: 'dismissed' }
 * - { status: 'failed', error }
 */
export async function openRazorpayOrderCheckout({
  keyId,
  orderId,
  amountPaise,
  currency = 'INR',
  packageName,
  credits,
  prefill = {}
}) {
  if (checkoutOpenerOverride) {
    return checkoutOpenerOverride({
      mode: 'order',
      keyId,
      orderId,
      amountPaise,
      currency,
      packageName,
      credits,
      prefill
    });
  }

  const RazorpayConstructor = await loadRazorpayCheckoutScript();

  return new Promise((resolve) => {
    let settled = false;
    const settleOnce = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const options = {
      key: keyId,
      order_id: orderId,
      amount: amountPaise,
      currency,
      name: 'LINKORA',
      description: `${packageName} Image Credit Pack (${credits} Credits • One-Time Purchase)`,
      theme: {
        color: '#10B981'
      },
      prefill: {
        ...(prefill.name ? { name: prefill.name } : {}),
        ...(prefill.email ? { email: prefill.email } : {})
      },
      handler: (response) => {
        settleOnce({
          status: 'paid',
          payload: {
            razorpay_payment_id: response?.razorpay_payment_id,
            razorpay_order_id: response?.razorpay_order_id || orderId,
            razorpay_signature: response?.razorpay_signature
          }
        });
      },
      modal: {
        ondismiss: () => {
          settleOnce({ status: 'dismissed' });
        }
      }
    };

    const rzp = new RazorpayConstructor(options);
    if (typeof rzp.on === 'function') {
      rzp.on('payment.failed', (failureEvent) => {
        const errInfo = failureEvent?.error || {};
        settleOnce({
          status: 'failed',
          error: {
            code: errInfo.code || 'RAZORPAY_PAYMENT_FAILED',
            description:
              errInfo.description ||
              errInfo.reason ||
              'Payment could not be completed in Razorpay Checkout.'
          }
        });
      });
    }

    rzp.open();
  });
}
