/** Small API client used by scenarios, tests and scripts. Failures become {ok: false, code}. */

/** @param send (Request) => Promise<Response>: the in-process handler, or global fetch */
export function fetchSafe(send, token, origin = 'http://lab.local') {
  const call = async (method, path, body, key) => {
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    if (key) headers['idempotency-key'] = key;
    const response = await send(
      new Request(origin + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    const data = await response.json();
    return response.ok
      ? { ok: true, status: response.status, code: 'OK', data }
      : { ok: false, status: response.status, code: data.error.code, error: data.error };
  };
  const must = async (promise) => {
    const r = await promise;
    if (!r.ok) throw new Error(`Unexpected ${r.status} ${r.code}: ${r.error.message}`);
    return r.data;
  };
  const query = (q) => new URLSearchParams(q).toString();

  const api = {
    token,
    call,
    hold: (request, key) => call('POST', '/api/holds', request, key),
    getHold: (id) => must(call('GET', `/api/holds/${id}`)),
    pay: (holdId, key) => call('POST', '/api/payments', { holdId }, key),
    gateway: (id, outcome) => call('POST', `/api/payments/${id}/simulate`, { outcome }),
    payment: (id) => must(call('GET', `/api/payments/${id}`)),
    confirm: (holdId, paymentId, key) => call('POST', '/api/bookings', { holdId, paymentId }, key),
    cancel: (pnr, paxIdx, key) => call('POST', `/api/bookings/${pnr}/cancel`, { paxIdx }, key),
    booking: (pnr) => must(call('GET', `/api/bookings/${pnr}`)),
    bookings: () => must(call('GET', '/api/bookings')),
    availability: async ({ trainNo, passengers, seatIds, ...q }) =>
      (await must(call('GET', `/api/trains/${trainNo}/availability?${query(q)}`)))[0],
    /** Hold and capture payment, stopping just before confirmation. */
    async holdAndPay(request) {
      const hold = await must(api.hold(request));
      const payment = await must(api.pay(hold.id));
      await must(api.gateway(payment.id, 'success'));
      return { hold, paymentId: payment.id };
    },
    async book(request) {
      const { hold, paymentId } = await api.holdAndPay(request);
      return must(api.confirm(hold.id, paymentId));
    },
  };
  return api;
}

/** {OK: 1, SEAT_UNAVAILABLE: 39} */
export const tally = (results) =>
  results.reduce((counts, r) => ({ ...counts, [r.code]: (counts[r.code] ?? 0) + 1 }), {});
