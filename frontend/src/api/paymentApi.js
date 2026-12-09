import { ApiError } from "./authApi"; // shared ApiError class
import { BASE, checkAuthTokens } from "./seoApi";
import { getBrowserCountry } from "../utils/geo";

function getPaymentAuthHeaders() {
  checkAuthTokens();
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${localStorage.getItem("id_token")}`,
    "X-Access-Token": localStorage.getItem("access_token"),
    "X-User-ID": localStorage.getItem("user_id"),
  };
}

async function get(path) {
  try {
    checkAuthTokens();
    const res = await fetch(`${BASE}${path}`, { method: "GET", headers: getPaymentAuthHeaders() });
    const data = await res.json().catch(() => ({}));

    if (res.status === 401) {
      localStorage.removeItem("id_token");
      localStorage.removeItem("access_token");
      localStorage.removeItem("user_id");
      throw new ApiError("TokenExpired", "Your session has expired. Please sign in again.");
    }
    if (!res.ok) {
      throw new ApiError(
        data?.code || "ServerError",
        data?.detail || data?.message || `Request failed (${res.status})`
      );
    }
    return data;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError("ServerError", error.message || "Request failed");
  }
}

async function post(path, body) {
  try {
    checkAuthTokens();
    const res = await fetch(`${BASE}${path}`, {
      method: "POST",
      headers: getPaymentAuthHeaders(),
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));

    if (res.status === 401) {
      localStorage.removeItem("id_token");
      localStorage.removeItem("access_token");
      localStorage.removeItem("user_id");
      throw new ApiError("TokenExpired", "Your session has expired. Please sign in again.");
    }
    if (res.status === 402) {
      throw new ApiError("PaymentRequired", data?.detail || "Payment required to access this feature.");
    }
    if (!res.ok) {
      throw new ApiError(
        data?.code || "ServerError",
        data?.detail || data?.message || `Request failed (${res.status})`
      );
    }
    return data;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError("ServerError", error.message || "Request failed");
  }
}

export const paymentApi = {
  getPlans: () => get(`/payment/plans?country=${encodeURIComponent(getBrowserCountry())}`),
  /** @param {string} planId - "starter" | "growth" | "scale"; @param {string} [billing] - "monthly" | "yearly" */
  createIntent: async (planId, billing = "monthly") => {
    const want = billing === "yearly" ? "yearly" : "monthly";
    const data = await post("/payment/create-intent", { plan_id: planId, billing: want, country: getBrowserCountry() });
    // Never open a checkout for a different billing period than the one chosen (e.g. a backend that does not know
    // yearly billing yet would quietly return the monthly price).
    if (want === "yearly" && data?.billing !== "yearly") {
      throw new Error("Yearly billing is not available on the server yet, so this checkout was not started. Please try again shortly or choose Monthly.");
    }
    return data;
  },
  /** @param {string} [paymentIntentId] - if provided, also live-polls Airwallex before returning status */
  getStatus: (paymentIntentId) =>
    get(`/payment/status${paymentIntentId ? `?payment_intent_id=${encodeURIComponent(paymentIntentId)}` : ""}`),
  getHistory: () => get("/payment/history"),
  /** Full details of one payment — credited or not, with the bank's error when it failed. */
  getPaymentDetail: (paymentIntentId) => get(`/payment/history/${encodeURIComponent(paymentIntentId)}`),
  /** The one-time Starter Pass for free accounts. The server picks INR (India) or SGD from the country. */
  createPassIntent: () => post("/payment/pass/create-intent", { country: getBrowserCountry() }),
  /** The pass price for this account's country: { currency, amount, eligible, ... } */
  getPass: () => get(`/payment/pass?country=${encodeURIComponent(getBrowserCountry())}`),
  /** @param {boolean} enabled */
};
