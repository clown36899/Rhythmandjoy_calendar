import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildHourlySlotRows,
  cancelNaverConfirmedReservation,
  checkNaverSmartplaceLogin,
  classifyNaverSessionCheck,
  classifyNaverCancelPanelText,
  ensureNaverWeeklyView,
  fetchNaverReservationPhone,
  gotoNaverWeekContainingDate,
  inspectNaverAvailability,
  inspectNaverReservationStatus,
  partitionNaverActionableSlotRows,
  saveNaverSchedule,
  scrollNaverCalendarToHour,
  selectNaverCancelPanelText,
  selectNaverRoom,
  selectNaverScheduleFormButton,
  selectNaverScheduleEditorPanel,
  waitForNaverCancelPanelIdentity,
  waitForNaverCancellationResult,
  waitForNaverSchedulePanelIdentity,
  waitForNaverWeeklySlotStatus,
} from './naver-playwright-availability.mjs';

test('distinguishes an explicit Naver login page from a transient calendar load failure', () => {
  assert.deepEqual(classifyNaverSessionCheck({
    url: 'https://nid.naver.com/nidlogin.login?mode=form',
  }), {
    ok: false,
    status: 'login_required',
    loginRequired: true,
    reason: 'Naver authentication page is visible',
  });

  const delayed = classifyNaverSessionCheck({
    url: 'https://partner.booking.naver.com/bizes/1257912/booking-calendar-view',
    calendarVisible: false,
  });
  assert.equal(delayed.status, 'check_failed');
  assert.equal(delayed.loginRequired, false);

  const navigationTimeout = classifyNaverSessionCheck({
    url: 'https://partner.spacecloud.kr/reservation-calendar',
    navigationError: 'page.goto: Timeout 15000ms exceeded',
  });
  assert.equal(navigationTimeout.status, 'check_failed');
  assert.match(navigationTimeout.reason, /navigation failed/);

  assert.equal(classifyNaverSessionCheck({
    url: 'https://partner.booking.naver.com/bizes/1257912/booking-calendar-view',
    calendarVisible: true,
  }).status, 'ready');

  assert.equal(classifyNaverSessionCheck({
    url: 'https://partner.booking.naver.com/bizes/1257912/booking-calendar-view',
    probeStatus: 200,
  }).status, 'ready');

  const redirected = classifyNaverSessionCheck({
    url: 'https://partner.booking.naver.com/bizes/1257912/booking-calendar-view',
    probeStatus: 302,
    redirectLocation: 'https://nid.naver.com/nidlogin.login?url=redacted',
  });
  assert.equal(redirected.status, 'login_required');

  const unavailable = classifyNaverSessionCheck({
    url: 'https://partner.booking.naver.com/bizes/1257912/booking-calendar-view',
    probeStatus: 503,
    probeAttempted: true,
  });
  assert.equal(unavailable.status, 'needs_check');
  assert.match(unavailable.reason, /HTTP 503/);

  assert.equal(classifyNaverSessionCheck({
    url: 'https://partner.booking.naver.com/bizes/1257912/booking-calendar-view',
    navigationError: 'request timed out',
    probeAttempted: true,
  }).status, 'needs_check');
});

test('checks Naver authentication with a lightweight redirect probe', async () => {
  const calls = [];
  const context = {
    request: {
      fetch: async (url, options) => {
        calls.push({ url, options });
        return {
          status: () => 200,
          headers: () => ({}),
        };
      },
    },
  };
  const result = await checkNaverSmartplaceLogin(context, {
    businessId: '1257912',
    timeoutMs: 4321,
  });

  assert.equal(result.status, 'ready');
  assert.equal(result.probe, 'head');
  assert.equal(result.probeStatus, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.method, 'HEAD');
  assert.equal(calls[0].options.maxRedirects, 0);
  assert.equal(calls[0].options.timeout, 4321);
});

function naverBookingApiResponse(status, body = null, headers = {}) {
  return {
    status: () => status,
    headers: () => headers,
    json: async () => body,
  };
}

const phoneLookupTask = {
  id: 842,
  roomKey: 'e',
  date: '2026-09-01',
  startTime: '13:00',
  endTime: '15:00',
  reservationNo: '9876543210',
};

test('reads an exact Naver booking phone through the authenticated detail API', async () => {
  const calls = [];
  let phone = '010-1234-5678';
  const context = {
    request: {
      fetch: async (url, options) => {
        calls.push({ url, options });
        return naverBookingApiResponse(200, {
          bookingId: 9876543210,
          businessId: 1257912,
          startDate: '2026-09-01T13:00:00+09:00',
          phone,
        });
      },
    },
  };

  const result = await fetchNaverReservationPhone(context, phoneLookupTask, {
    businessId: '1257912',
    timeoutMs: 4321,
  });

  assert.deepEqual(result, {
    status: 'found',
    phone: '01012345678',
    maskedPhone: '010-****-5678',
    source: 'naver-booking-api',
    reservationNo: '9876543210',
    apiStatus: 200,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://partner.booking.naver.com/api/businesses/1257912/bookings/9876543210');
  assert.equal(calls[0].options.method, 'GET');
  assert.equal(calls[0].options.maxRedirects, 0);
  assert.equal(calls[0].options.timeout, 4321);
  assert.equal(calls[0].options.headers['X-Booking-Naver-Role'], 'OWNER');

  phone = '***-****-5678';
  const masked = await fetchNaverReservationPhone(context, phoneLookupTask);
  assert.equal(masked.status, 'not_found');
  assert.equal(masked.reason, 'naver-phone-not-visible');
  assert.equal(masked.phone, '');
});

test('never returns a phone when any Naver booking identity field does not exactly match', async () => {
  for (const mismatch of [
    { bookingId: '1111111111' },
    { businessId: '9999999' },
    { startDate: '2026-09-02' },
  ]) {
    const context = {
      request: {
        fetch: async () => naverBookingApiResponse(200, {
          bookingId: '9876543210',
          businessId: '1257912',
          startDate: '2026-09-01',
          phone: '010-9999-8888',
          ...mismatch,
        }),
      },
    };

    const result = await fetchNaverReservationPhone(context, phoneLookupTask);

    assert.equal(result.status, 'not_found');
    assert.equal(result.reason, 'naver-booking-api-identity-mismatch');
    assert.equal(result.phone, '');
    assert.equal(result.maskedPhone, '');
  }
});

test('classifies Naver booking API authentication and transient failures without rendering the SPA', async () => {
  const loginContext = {
    request: {
      fetch: async () => naverBookingApiResponse(302, null, {
        location: 'https://nid.naver.com/nidlogin.login?url=redacted',
      }),
    },
  };
  const unavailableContext = {
    request: {
      fetch: async () => naverBookingApiResponse(503),
    },
  };

  const login = await fetchNaverReservationPhone(loginContext, phoneLookupTask);
  const unavailable = await fetchNaverReservationPhone(unavailableContext, phoneLookupTask);

  assert.equal(login.status, 'login_required');
  assert.equal(login.reason, 'naver-login-required');
  assert.equal(unavailable.status, 'unavailable');
  assert.equal(unavailable.reason, 'naver-booking-api-http-503');
  assert.equal(unavailable.phone, '');
});

test('returns a retryable Naver API result when the exact request cannot complete', async () => {
  const context = {
    request: {
      fetch: async () => {
        throw new Error('apiRequestContext.fetch: Timeout 15000ms exceeded.\n- cookie: NID_SES=must-not-leak');
      },
    },
  };

  const result = await fetchNaverReservationPhone(context, phoneLookupTask);

  assert.equal(result.status, 'unavailable');
  assert.equal(result.reason, 'naver-booking-api-request-failed:Timeout 15000ms exceeded');
  assert.doesNotMatch(result.reason, /cookie|NID_SES|must-not-leak/i);
  assert.equal(result.phone, '');
});

test('reads every supported Naver reservation status from the exact booking API without opening the SPA', async () => {
  const expectedByCode = new Map([
    ['RC02', { status: '신청', exists: true }],
    ['RC03', { status: '확정', exists: true }],
    ['RC04', { status: '취소', exists: false }],
    ['RC05', { status: '노쇼', exists: true }],
    ['RC06', { status: '취소', exists: false }],
    ['RC08', { status: '완료', exists: true }],
  ]);

  for (const [bookingStatusCode, expected] of expectedByCode) {
    const calls = [];
    const context = {
      pages: () => {
        throw new Error('reservation status inspection must not open the Naver SPA');
      },
      request: {
        fetch: async (url, options) => {
          calls.push({ url, options });
          return naverBookingApiResponse(200, {
            bookingId: 9876543210,
            businessId: 1257912,
            startDate: '2026-09-01T13:00:00+09:00',
            bookingStatusCode,
          });
        },
      },
    };

    const result = await inspectNaverReservationStatus(context, phoneLookupTask, {
      businessId: '1257912',
      timeoutMs: 4321,
    });

    assert.equal(result.status, expected.status);
    assert.equal(result.exists, expected.exists);
    assert.equal(result.reason, '');
    assert.equal(result.source, 'naver-booking-api');
    assert.equal(result.bookingStatusCode, bookingStatusCode);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://partner.booking.naver.com/api/businesses/1257912/bookings/9876543210');
    assert.equal(calls[0].options.timeout, 4321);
  }
});

test('keeps Naver API identity, authentication, transport, and unknown-status failures non-destructive', async () => {
  const cases = [
    {
      response: naverBookingApiResponse(200, {
        bookingId: 1111111111,
        businessId: 1257912,
        startDate: '2026-09-01',
        bookingStatusCode: 'RC04',
      }),
      expected: { status: 'not_found', exists: false, reason: 'naver-booking-api-identity-mismatch' },
    },
    {
      response: naverBookingApiResponse(302, null, {
        location: 'https://nid.naver.com/nidlogin.login?url=redacted',
      }),
      expected: { status: 'login_required', exists: false, reason: 'naver-login-required' },
    },
    {
      response: naverBookingApiResponse(503),
      expected: { status: 'unavailable', exists: false, reason: 'naver-booking-api-http-503' },
    },
    {
      response: naverBookingApiResponse(200, {
        bookingId: 9876543210,
        businessId: 1257912,
        startDate: '2026-09-01',
        bookingStatusCode: 'RC99',
      }),
      expected: { status: 'needs_review', exists: true, reason: 'naver-booking-status-unsupported:RC99' },
    },
  ];

  for (const { response, expected } of cases) {
    const context = {
      pages: () => {
        throw new Error('reservation status failure handling must not open the Naver SPA');
      },
      request: { fetch: async () => response },
    };
    const result = await inspectNaverReservationStatus(context, phoneLookupTask);
    assert.equal(result.status, expected.status);
    assert.equal(result.exists, expected.exists);
    assert.equal(result.reason, expected.reason);
    assert.notEqual(result.status, '취소', 'an uncertain read must never authorize canceled side effects');
  }
});

test('confirms a Naver cancellation from the exact booking API without waiting for SPA timers', async () => {
  let uiReads = 0;
  let locatorCalls = 0;
  const context = {
    request: {
      fetch: async () => naverBookingApiResponse(200, {
        bookingId: 9876543210,
        businessId: 1257912,
        startDate: '2026-09-01',
        bookingStatusCode: 'RC04',
        totalPrice: 12000, refundPrice: 0,
      }),
    },
  };
  const page = {
    evaluate: async () => {
      uiReads += 1;
      return { state: 'waiting', confirmButtonCount: 0, sidePanelOpen: true };
    },
    locator: () => {
      locatorCalls += 1;
      throw new Error('a confirmed API cancellation must not click a DOM confirmation');
    },
    waitForTimeout: async () => {
      throw new Error('blind elapsed waits are forbidden after a Naver cancel submit');
    },
  };

  const result = await waitForNaverCancellationResult(context, page, phoneLookupTask, {
    businessId: '1257912',
    timeoutMs: 4321,
    pollMs: 1,
  });

  assert.equal(result.confirmed, true);
  assert.equal(result.afterStatus, '취소');
  assert.equal(result.apiAttempts, 1);
  assert.deepEqual(result.lastInspection.refundAmounts, { paidAmount: 12000, refundAmount: 0, retainedAmount: 12000 });
  assert.equal(result.modalConfirmClicked, false);
  assert.equal(uiReads, 0);
  assert.equal(locatorCalls, 0);
});

test('clicks one Naver DOM confirmation at most once while the exact API is still pending', async () => {
  const statusCodes = ['RC03', 'RC03', 'RC04'];
  let apiCalls = 0;
  let modalClicks = 0;
  let uiReads = 0;
  const context = {
    request: {
      fetch: async () => {
        const bookingStatusCode = statusCodes[Math.min(apiCalls, statusCodes.length - 1)];
        apiCalls += 1;
        return naverBookingApiResponse(200, {
          bookingId: 9876543210,
          businessId: 1257912,
          startDate: '2026-09-01',
          bookingStatusCode,
        });
      },
    },
  };
  const modal = {
    count: async () => 1,
    first: () => modal,
    click: async () => { modalClicks += 1; },
  };
  const page = {
    evaluate: async () => {
      uiReads += 1;
      return { state: 'confirm-visible', confirmButtonCount: 1, sidePanelOpen: true };
    },
    locator: () => ({ filter: () => modal }),
    waitForTimeout: async () => {
      throw new Error('blind elapsed waits are forbidden after a Naver cancel submit');
    },
  };

  const result = await waitForNaverCancellationResult(context, page, phoneLookupTask, {
    businessId: '1257912',
    timeoutMs: 100,
    pollMs: 1,
  });

  assert.equal(result.confirmed, true);
  assert.equal(result.apiAttempts, 3);
  assert.equal(result.uiChecks, 2);
  assert.equal(result.modalConfirmClicked, true);
  assert.equal(modalClicks, 1);
  assert.equal(uiReads, 2);
});

test('blocks an ambiguous Naver cancel confirmation without clicking either candidate', async () => {
  let modalClicks = 0;
  const context = {
    request: {
      fetch: async () => naverBookingApiResponse(200, {
        bookingId: 9876543210,
        businessId: 1257912,
        startDate: '2026-09-01',
        bookingStatusCode: 'RC03',
      }),
    },
  };
  const modal = {
    count: async () => 2,
    first: () => modal,
    click: async () => { modalClicks += 1; },
  };
  const page = {
    evaluate: async () => ({ state: 'ambiguous-confirm', confirmButtonCount: 2, sidePanelOpen: true }),
    locator: () => ({ filter: () => modal }),
    waitForTimeout: async () => {
      throw new Error('blind elapsed waits are forbidden after a Naver cancel submit');
    },
  };

  await assert.rejects(
    waitForNaverCancellationResult(context, page, phoneLookupTask, {
      businessId: '1257912',
      timeoutMs: 4321,
      pollMs: 1,
    }),
    /confirmation button count 2/,
  );
  assert.equal(modalClicks, 0);
});

test('keeps the Naver cancel checkpoint before one submit and verifies through the exact API helper', () => {
  const source = cancelNaverConfirmedReservation.toString();
  const guardIndex = source.indexOf("typeof beforeConfirm === 'function'");
  const checkpointIndex = source.indexOf('row.submissionAttempted = true');
  const submitIndex = source.indexOf('cancelButton.first().click');
  const verifyIndex = source.indexOf('waitForNaverCancellationResult');

  assert.ok(guardIndex >= 0 && guardIndex < checkpointIndex);
  assert.ok(checkpointIndex < submitIndex);
  assert.ok(submitIndex < verifyIndex);
  assert.doesNotMatch(source, /waitForTimeout|naverBookingListUrl/);
  assert.match(waitForNaverCancellationResult.toString(), /inspectNaverReservationStatus/);
  assert.doesNotMatch(waitForNaverCancellationResult.toString(), /page\.goto|page\.waitForTimeout/);
});

test('selects the Naver weekly view by rendered state without blind elapsed waits', async () => {
  let selectedView = '월간';
  let viewClicks = 0;
  let weeklyClicks = 0;
  const waitCalls = [];
  const weeklyOption = {
    first: () => weeklyOption,
    waitFor: async (options) => { waitCalls.push({ type: 'option', options }); },
    count: async () => 1,
    click: async () => {
      weeklyClicks += 1;
      selectedView = '주간';
    },
  };
  const viewButton = {
    count: async () => 1,
    click: async () => { viewClicks += 1; },
  };
  const page = {
    evaluate: async () => selectedView,
    locator: (selector) => (selector === 'button[class*="Select__btn-selected"]'
      ? viewButton
      : { filter: () => weeklyOption }),
    waitForFunction: async (predicate, expected, options) => {
      waitCalls.push({ type: 'selected-view', predicate, expected, options });
    },
    waitForTimeout: async () => {
      throw new Error('blind elapsed waits are forbidden while selecting the Naver weekly view');
    },
  };

  await ensureNaverWeeklyView(page, { timeoutMs: 4321 });

  assert.equal(viewClicks, 1);
  assert.equal(weeklyClicks, 1);
  assert.equal(waitCalls.length, 2);
  assert.deepEqual(waitCalls[0].options, { state: 'visible', timeout: 4321 });
  assert.equal(waitCalls[1].expected, '주간');
  assert.equal(waitCalls[1].options.timeout, 4321);
});

test('waits for the requested Naver room tab to render, then for that room to become active', async () => {
  let activeRoom = 'B홀';
  let rendered = false;
  let roomClicks = 0;
  const waitCalls = [];
  const roomButton = {
    waitFor: async (options) => {
      assert.deepEqual(options, { state: 'visible', timeout: 4321 });
      rendered = true;
    },
    scrollIntoViewIfNeeded: async () => { assert.equal(rendered, true); },
    getAttribute: async () => 'BizItemsTab__product',
    click: async () => {
      assert.equal(rendered, true);
      roomClicks += 1;
      activeRoom = 'A홀';
    },
  };
  const page = {
    locator: () => ({ filter: ({ hasText }) => {
      assert.equal(hasText, 'A홀');
      return roomButton;
    } }),
    evaluate: async () => activeRoom,
    waitForFunction: async (predicate, expected, options) => {
      waitCalls.push({ predicate, expected, options });
    },
    waitForTimeout: async () => {
      throw new Error('blind elapsed waits are forbidden while selecting a Naver room');
    },
  };

  await selectNaverRoom(page, 'a', { timeoutMs: 4321 });

  assert.equal(roomClicks, 1);
  assert.equal(waitCalls.length, 1);
  assert.equal(waitCalls[0].expected, 'A홀');
  assert.equal(waitCalls[0].options.timeout, 4321);
});

test('does not click or wait for activation when the requested Naver room is already active', async () => {
  let roomClicks = 0;
  let waitCount = 0;
  const roomButton = {
    waitFor: async () => {},
    scrollIntoViewIfNeeded: async () => {},
    getAttribute: async () => 'BizItemsTab__product BizItemsTab__active',
    click: async () => { roomClicks += 1; },
  };
  const page = {
    locator: () => ({ filter: () => roomButton }),
    evaluate: async () => 'A홀',
    waitForFunction: async () => { waitCount += 1; },
    waitForTimeout: async () => {
      throw new Error('blind elapsed waits are forbidden while selecting a Naver room');
    },
  };

  await selectNaverRoom(page, 'a', { timeoutMs: 4321 });

  assert.equal(roomClicks, 0);
  assert.equal(waitCount, 0);
});

function buildNaverDatePickerPage({ failTargetPeriod = false } = {}) {
  const state = {
    periodText: '2026. 8. 23. 일 ~ 8. 29. 토',
    layerOpen: false,
    visibleMonths: [{ year: 2026, month: 8 }, { year: 2026, month: 9 }],
    triggerClicks: 0,
    monthNextClicks: 0,
    monthPrevClicks: 0,
    weeklyArrowClicks: 0,
    dayClicks: 0,
    applyClicks: 0,
    cancelClicks: 0,
  };

  const locator = (path, patterns = [], nthIndex = null) => {
    const api = {
      locator: (selector) => locator(`${path} ${selector}`, patterns, nthIndex),
      filter: ({ hasText }) => locator(path, [...patterns, hasText], nthIndex),
      nth: (index) => locator(path, patterns, index),
      first: () => api,
      count: async () => {
        if (path.includes('Calendar__btn-day')) return 31;
        if (path.includes('DatePeriodCalendar__monthly') && !path.includes('Calendar__btn-day')) {
          const pattern = patterns.at(-1);
          return state.visibleMonths.filter(({ year, month }) => pattern.test(`${year}.${month} `)).length;
        }
        return 1;
      },
      isVisible: async () => {
        if (path.includes('DatePeriodCalendar__layer-calendar') && !path.includes('button')) {
          return state.layerOpen;
        }
        if (patterns.some((pattern) => pattern.test('취소'))) return state.layerOpen;
        return true;
      },
      isEnabled: async () => true,
      waitFor: async ({ state: wantedState }) => {
        assert.equal(wantedState, 'visible');
        if (path.includes('DatePeriodCalendar__layer-calendar') && !path.includes('button') && !state.layerOpen) {
          throw new Error('date picker did not open');
        }
        if (path.includes('DatePeriodCalendar__monthly') && !path.includes('Calendar__btn-day')) {
          const pattern = patterns.at(-1);
          const found = state.visibleMonths.some(({ year, month }) => pattern.test(`${year}.${month} `));
          if (!found) throw new Error('expected picker month did not render');
        }
        if (path.includes('DatePeriodCalendar__date-info') && patterns.length) {
          if (failTargetPeriod || !patterns.at(-1).test(state.periodText)) {
            const timeout = new Error('exact target period did not render');
            timeout.name = 'TimeoutError';
            throw timeout;
          }
        }
      },
      click: async () => {
        if (path.includes('DatePeriodCalendar__date-info')) {
          state.triggerClicks += 1;
          state.layerOpen = true;
          return;
        }
        if (path.includes('DatePeriodCalendar__btn-monthly') && path.includes('DatePeriodCalendar__next')) {
          state.monthNextClicks += 1;
          state.visibleMonths = state.visibleMonths.map(({ year, month }) => {
            const index = (year * 12) + month;
            return { year: Math.floor(index / 12), month: (index % 12) + 1 };
          });
          return;
        }
        if (path.includes('DatePeriodCalendar__btn-monthly') && path.includes('DatePeriodCalendar__prev')) {
          state.monthPrevClicks += 1;
          state.visibleMonths = state.visibleMonths.map(({ year, month }) => {
            const index = (year * 12) + month - 2;
            return { year: Math.floor(index / 12), month: (index % 12) + 1 };
          });
          return;
        }
        if (path.includes('DatePeriodCalendar__next') || path.includes('DatePeriodCalendar__prev')) {
          state.weeklyArrowClicks += 1;
          return;
        }
        if (path.includes('Calendar__btn-day')) {
          assert.equal(nthIndex, 30);
          state.dayClicks += 1;
          return;
        }
        if (patterns.some((pattern) => pattern.test('적용'))) {
          state.applyClicks += 1;
          state.layerOpen = false;
          if (!failTargetPeriod) state.periodText = '2026. 10. 25. 일 ~ 10. 31. 토';
          return;
        }
        if (patterns.some((pattern) => pattern.test('취소'))) {
          state.cancelClicks += 1;
          state.layerOpen = false;
        }
      },
    };
    return api;
  };

  return {
    state,
    page: {
      evaluate: async (operation) => (
        String(operation).includes('DatePeriodCalendar__monthly')
          ? state.visibleMonths
          : state.periodText
      ),
      locator: (selector) => locator(selector),
      waitForTimeout: async () => {
        throw new Error('blind elapsed waits are forbidden while navigating Naver weeks');
      },
    },
  };
}

test('selects the exact Naver date in one picker flow instead of repeated weekly arrows', async () => {
  const { page, state } = buildNaverDatePickerPage();

  const period = await gotoNaverWeekContainingDate(page, '2026-10-31', { timeoutMs: 4321 });

  assert.deepEqual(period, {
    start: '2026-10-25',
    end: '2026-10-31',
    text: '2026. 10. 25. 일 ~ 10. 31. 토',
  });
  assert.equal(state.triggerClicks, 1);
  assert.equal(state.monthNextClicks, 1);
  assert.equal(state.monthPrevClicks, 0);
  assert.equal(state.weeklyArrowClicks, 0);
  assert.equal(state.dayClicks, 1);
  assert.equal(state.applyClicks, 1);
  assert.equal(state.cancelClicks, 0);
});

test('never reapplies the Naver date picker when the exact target week is uncertain', async () => {
  const { page, state } = buildNaverDatePickerPage({ failTargetPeriod: true });

  await assert.rejects(
    gotoNaverWeekContainingDate(page, '2026-10-31', { timeoutMs: 4321 }),
    /target week was not confirmed: expected 2026-10-25~2026-10-31/,
  );
  assert.equal(state.weeklyArrowClicks, 0);
  assert.equal(state.dayClicks, 1);
  assert.equal(state.applyClicks, 1);
  assert.equal(state.cancelClicks, 0);
});

test('does not open the Naver date picker when the target is already in the rendered week', async () => {
  let locatorCalls = 0;
  const page = {
    evaluate: async () => '2026. 8. 23. 일 ~ 8. 29. 토',
    locator: () => {
      locatorCalls += 1;
      throw new Error('the date picker must stay closed for an already rendered week');
    },
  };

  const period = await gotoNaverWeekContainingDate(page, '2026-08-27', { timeoutMs: 4321 });

  assert.equal(period.start, '2026-08-23');
  assert.equal(period.end, '2026-08-29');
  assert.equal(locatorCalls, 0);
});

test('waits for the requested Naver hour row and exact rendered day slot after scrolling', async () => {
  const evaluateCalls = [];
  const waitCalls = [];
  const page = {
    evaluate: async (operation, argument) => {
      evaluateCalls.push({ operation, argument });
    },
    waitForFunction: async (predicate, expected, options) => {
      waitCalls.push({ predicate, expected, options });
    },
    waitForTimeout: async () => {
      throw new Error('blind elapsed waits are forbidden after scrolling the Naver calendar');
    },
  };

  await scrollNaverCalendarToHour(page, 13, { timeoutMs: 4321, targetDay: 4 });

  assert.equal(evaluateCalls.length, 1);
  assert.equal(evaluateCalls[0].argument, 13);
  assert.equal(waitCalls.length, 2);
  assert.deepEqual(waitCalls[0].expected, { targetHour: 13 });
  assert.equal(waitCalls[0].options.timeout, 4321);
  assert.deepEqual(waitCalls[1].expected, {
    wantedDay: 4,
    wantedHour: 13,
    wantedMarker: '',
    expectedStatus: '__rhythmjoy_slot_ready__',
  });
  assert.equal(waitCalls[1].options.timeout, 4321);

  const targetRow = { className: 'Calendar__week-row', children: [] };
  const rowWrap = {
    children: Array.from({ length: 24 }, (_, index) => (
      index === 13 ? targetRow : { className: 'Calendar__week-row', children: [] }
    )),
  };
  const buttonRect = {
    width: 0, height: 0, top: 0, bottom: 0, left: 0, right: 0,
  };
  const button = {
    className: 'calendar-btn avail',
    innerText: '예약가능',
    textContent: '예약가능',
    getAttribute: (name) => (name === 'title' ? '예약가능' : ''),
    getBoundingClientRect: () => buttonRect,
  };
  const cells = Array.from({ length: 7 }, () => ({
    className: 'Calendar__week-cell',
    innerText: '',
    textContent: '',
    querySelectorAll: () => [],
  }));
  const originalGlobals = {
    document: globalThis.document,
    innerHeight: globalThis.innerHeight,
    innerWidth: globalThis.innerWidth,
  };
  try {
    globalThis.document = {
      querySelector: (selector) => selector.includes('Calendar__row-wrap') ? rowWrap : null,
      querySelectorAll: () => [],
    };
    globalThis.innerHeight = 1000;
    globalThis.innerWidth = 1000;
    assert.equal(waitCalls[1].predicate(waitCalls[1].expected), false);

    cells[4] = { ...cells[4], querySelectorAll: () => [button] };
    targetRow.children = cells;
    assert.equal(waitCalls[1].predicate(waitCalls[1].expected), false);

    Object.assign(buttonRect, {
      width: 100, height: 40, top: 100, bottom: 140, left: 100, right: 200,
    });
    assert.equal(waitCalls[1].predicate(waitCalls[1].expected), true);

    const slots = Array.from({ length: 7 }, () => ({
      className: 'CalendarTable__cell-slot',
      scrollIntoView() {},
      querySelectorAll: () => [],
    }));
    slots.forEach((cell, index) => { cell.nextElementSibling = slots[index + 1]; });
    const hourCell = { querySelector: () => ({ textContent: '오후 1:00' }), nextElementSibling: slots[0] };
    const grid = { querySelectorAll: (selector) => selector.includes('time-cell') ? { 13: hourCell } : slots };
    globalThis.document.querySelector = () => grid;
    const read = () => waitCalls[1].predicate({ ...waitCalls[1].expected, expectedStatus: '' }).status;
    let count = '1';
    let title = '예약가능';
    slots[4].querySelectorAll = () => [{
      ...button,
      className: 'CalendarStatusButton__btn-status',
      getAttribute: () => title,
      querySelector: () => ({ textContent: count }),
    }];
    assert.equal(read(), 'available');
    count = '0';
    assert.equal(read(), 'soldout');
    count = '';
    assert.equal(read(), 'unknown');
    title = '예약불가';
    assert.equal(read(), 'suspended');
    title = '확정';
    assert.equal(read(), 'confirmed');
    hourCell.querySelector = () => ({ textContent: '오후 2:00' });
    assert.equal(read(), 'not_found');
  } finally {
    for (const [key, value] of Object.entries(originalGlobals)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
});

test('waits for the exact Naver weekly slot status and then re-reads it authoritatively', async () => {
  const waitCalls = [];
  const slot = {
    status: 'suspended',
    marker: 'rhythmjoy-target-test',
    cellText: '예약불가',
    buttons: [{ title: '예약불가', className: 'calendar-btn suspended', visible: true }],
  };
  const page = {
    waitForFunction: async (predicate, expected, options) => {
      waitCalls.push({ predicate, expected, options });
    },
    evaluate: async () => slot,
    waitForTimeout: async () => {
      throw new Error('blind elapsed waits are forbidden while confirming a Naver slot status');
    },
  };

  const result = await waitForNaverWeeklySlotStatus(page, {
    date: '2026-09-03',
    startTime: '13:00',
  }, 'suspended', { timeoutMs: 4321 });

  assert.equal(result, slot);
  assert.equal(waitCalls.length, 1);
  assert.equal(waitCalls[0].expected.wantedHour, 13);
  assert.equal(waitCalls[0].expected.wantedDay, 4);
  assert.equal(waitCalls[0].expected.expectedStatus, 'suspended');
  assert.equal(waitCalls[0].options.timeout, 4321);
});

test('rejects a Naver slot status when the final authoritative read disagrees', async () => {
  const page = {
    waitForFunction: async () => {},
    evaluate: async () => ({
      status: 'available',
      marker: 'rhythmjoy-target-test',
      cellText: '예약가능',
      buttons: [{ title: '예약가능', className: 'calendar-btn avail', visible: true }],
    }),
    waitForTimeout: async () => {
      throw new Error('blind elapsed waits are forbidden while confirming a Naver slot status');
    },
  };

  await assert.rejects(
    waitForNaverWeeklySlotStatus(page, {
      date: '2026-09-03',
      startTime: '13:00',
    }, 'suspended', { timeoutMs: 4321 }),
    /did not become suspended/,
  );
});

test('selects a Naver schedule form value only after the option is visible and the field changes', async () => {
  let currentText = '예약가능';
  let fieldClicks = 0;
  let optionClicks = 0;
  const waitCalls = [];
  const field = {
    count: async () => 1,
    click: async () => { fieldClicks += 1; },
  };
  const option = {
    count: async () => 1,
    click: async () => {
      optionClicks += 1;
      currentText = '예약불가';
    },
  };
  const page = {
    evaluate: async () => ({ ok: true, text: currentText }),
    locator: (selector) => (selector.startsWith('button[data-rhythmjoy-form-target=')
      ? field
      : { filter: () => option }),
    waitForFunction: async (predicate, expected, options) => {
      waitCalls.push({ predicate, expected, options });
    },
    waitForTimeout: async () => {
      throw new Error('blind elapsed waits are forbidden while selecting a Naver schedule form value');
    },
  };

  const result = await selectNaverScheduleFormButton(page, '예약상태', 0, '예약불가', { timeoutMs: 4321 });

  assert.deepEqual(result, { changed: true, value: '예약불가' });
  assert.equal(fieldClicks, 1);
  assert.equal(optionClicks, 1);
  assert.equal(waitCalls.length, 2);
  assert.deepEqual(waitCalls[0].expected, ['예약불가']);
  assert.equal(waitCalls[0].options.timeout, 4321);
  assert.equal(waitCalls[1].expected.groupLabel, '예약상태');
  assert.equal(waitCalls[1].expected.buttonIndex, 0);
  assert.deepEqual(waitCalls[1].expected.expectedTexts, ['예약불가']);
  assert.equal(waitCalls[1].options.timeout, 4321);
});

test('does not reopen a Naver schedule form field that already has an accepted variant', async () => {
  let locatorCalls = 0;
  let waitCalls = 0;
  const page = {
    evaluate: async () => ({ ok: true, text: '자정 12:00' }),
    locator: () => {
      locatorCalls += 1;
      throw new Error('an already-selected form value must not be clicked');
    },
    waitForFunction: async () => { waitCalls += 1; },
    waitForTimeout: async () => {
      throw new Error('blind elapsed waits are forbidden while selecting a Naver schedule form value');
    },
  };

  const result = await selectNaverScheduleFormButton(
    page,
    '적용시간',
    1,
    ['오전 12:00', '자정 12:00'],
    { timeoutMs: 4321 },
  );

  assert.deepEqual(result, { changed: false, value: '자정 12:00' });
  assert.equal(locatorCalls, 0);
  assert.equal(waitCalls, 0);
});

test('rejects a Naver form selection when the final field value did not change', async () => {
  const field = {
    count: async () => 1,
    click: async () => {},
  };
  const option = {
    count: async () => 1,
    click: async () => {},
  };
  const page = {
    evaluate: async () => ({ ok: true, text: '예약가능' }),
    locator: (selector) => (selector.startsWith('button[data-rhythmjoy-form-target=')
      ? field
      : { filter: () => option }),
    waitForFunction: async () => {},
    waitForTimeout: async () => {
      throw new Error('blind elapsed waits are forbidden while selecting a Naver schedule form value');
    },
  };

  await assert.rejects(
    selectNaverScheduleFormButton(page, '예약상태', 0, '예약불가', { timeoutMs: 4321 }),
    /did not apply/,
  );
});

test('selects the full Naver schedule editor instead of the visible header shell', () => {
  const selected = selectNaverScheduleEditorPanel([
    {
      visible: true,
      text: '예약정보 닫기',
      formGroupCount: 0,
      saveButtonCount: 0,
    },
    {
      visible: true,
      text: '예약정보 닫기 예약가능 설정 상품 C홀 적용날짜 2026. 8. 12. 적용시간 오후 7:00 오후 8:00 예약상태 예약가능 설정변경',
      formGroupCount: 6,
      saveButtonCount: 1,
    },
  ]);

  assert.match(selected.text, /C홀/);
  assert.equal(selected.formGroupCount, 6);
  assert.equal(selected.saveButtonCount, 1);
});

test('does not accept a header-only side layer as the schedule editor', () => {
  assert.equal(selectNaverScheduleEditorPanel([{
    visible: true,
    text: '예약정보 닫기',
    formGroupCount: 0,
    saveButtonCount: 0,
  }]), null);
});

test('waits for the exact Naver schedule editor identity instead of an elapsed delay', async () => {
  const waitCalls = [];
  const page = {
    waitForTimeout: async () => {
      throw new Error('blind elapsed waits are forbidden for the Naver schedule editor');
    },
    waitForFunction: async (predicate, expected, options) => {
      waitCalls.push({ predicate, expected, options });
    },
    evaluate: async () => [{
      visible: true,
      text: 'A홀 2026.9.3 오후 1:00 오후 2:00 예약가능 설정변경',
      formGroupCount: 2,
      saveButtonCount: 1,
    }],
  };

  const result = await waitForNaverSchedulePanelIdentity(page, {
    roomKey: 'a',
    date: '2026-09-03',
    startTime: '13:00',
    endTime: '14:00',
  }, '예약가능', { timeoutMs: 4321 });

  assert.equal(result.ok, true);
  assert.equal(result.timedOut, false);
  assert.equal(waitCalls.length, 1);
  assert.equal(waitCalls[0].expected.roomName, 'A홀');
  assert.equal(waitCalls[0].expected.dateText, '2026.9.3');
  assert.deepEqual(waitCalls[0].expected.startTexts, ['오후 1:00']);
  assert.deepEqual(waitCalls[0].expected.endTexts, ['오후 2:00']);
  assert.equal(waitCalls[0].expected.expectedStatus, '예약가능');
  assert.equal(waitCalls[0].options.timeout, 4321);
});

test('keeps a loaded wrong Naver schedule panel blocked after the identity wait cap', async () => {
  const timeout = new Error('page.waitForFunction: Timeout 4321ms exceeded');
  timeout.name = 'TimeoutError';
  const page = {
    waitForTimeout: async () => {
      throw new Error('blind elapsed waits are forbidden for the Naver schedule editor');
    },
    waitForFunction: async () => {
      throw timeout;
    },
    evaluate: async () => [{
      visible: true,
      text: 'B홀 2026.9.4 오후 3:00 오후 4:00 예약가능 설정변경',
      formGroupCount: 2,
      saveButtonCount: 1,
    }],
  };

  const result = await waitForNaverSchedulePanelIdentity(page, {
    roomKey: 'a',
    date: '2026-09-03',
    startTime: '13:00',
    endTime: '14:00',
  }, '예약가능', { timeoutMs: 4321 });

  assert.equal(result.ok, false);
  assert.equal(result.timedOut, true);
  assert.ok(result.errors.includes('room:A홀'));
  assert.ok(result.errors.includes('date:2026.9.3'));
});

test('saves a Naver schedule once and waits for the editor to actually close', async () => {
  let saveClicks = 0;
  const waitCalls = [];
  const save = {
    count: async () => 1,
    click: async () => { saveClicks += 1; },
  };
  const page = {
    on: () => {},
    off: () => {},
    locator: () => ({ filter: () => save }),
    waitForTimeout: async () => {
      throw new Error('blind elapsed waits are forbidden after Naver schedule save');
    },
    waitForFunction: async (predicate, argument, options) => {
      waitCalls.push({ predicate, argument, options });
    },
  };

  const result = await saveNaverSchedule(page, { timeoutMs: 4321 });

  assert.equal(saveClicks, 1);
  assert.equal(result.panelClosed, true);
  assert.equal(waitCalls.length, 1);
  assert.equal(waitCalls[0].options.timeout, 4321);
});

test('never repeats a Naver save when the editor close result is uncertain', async () => {
  let saveClicks = 0;
  const timeout = new Error('page.waitForFunction: Timeout 4321ms exceeded');
  timeout.name = 'TimeoutError';
  const save = {
    count: async () => 1,
    click: async () => { saveClicks += 1; },
  };
  const page = {
    on: () => {},
    off: () => {},
    locator: () => ({ filter: () => save }),
    waitForFunction: async () => { throw timeout; },
  };

  await assert.rejects(
    saveNaverSchedule(page, { timeoutMs: 4321 }),
    /did not close after save/,
  );
  assert.equal(saveClicks, 1);
});

test('skips started Naver slots and keeps later slots actionable in Korea time', () => {
  const slots = buildHourlySlotRows({
    date: '2026-08-14',
    startTime: '12:00',
    endTime: '16:00',
  });
  const partition = partitionNaverActionableSlotRows(slots, {
    now: new Date('2026-08-14T12:15:00+09:00'),
  });

  assert.deepEqual(
    partition.inactiveStarted.map((slot) => `${slot.startTime}-${slot.endTime}`),
    ['12:00-13:00'],
  );
  assert.deepEqual(
    partition.actionable.map((slot) => `${slot.startTime}-${slot.endTime}`),
    ['13:00-14:00', '14:00-15:00', '15:00-16:00'],
  );
});

test('treats a slot as inactive exactly at its start time', () => {
  const slots = buildHourlySlotRows({
    date: '2026-08-14',
    startTime: '12:00',
    endTime: '13:00',
  });
  const partition = partitionNaverActionableSlotRows(slots, {
    now: new Date('2026-08-14T12:00:00+09:00'),
  });

  assert.equal(partition.inactiveStarted.length, 1);
  assert.equal(partition.actionable.length, 0);
});

const cancelTask = {
  roomKey: 'c',
  date: '2026-08-20',
  startTime: '13:00',
  endTime: '14:00',
};

test('selects the complete visible Naver side layer instead of its reservation-number node', () => {
  const completePanel = '예약 취소 닫기 확정 예약번호 1327441965 C홀 이용일 2026. 8. 20. 오후 1:00 ~ 오후 2:00';
  const selected = selectNaverCancelPanelText({
    sideLayers: ['1327441965', completePanel],
    reservationContainers: ['1327441965'],
    bodyText: `예약 0건 ${completePanel}`,
  }, '1327441965');

  assert.equal(selected, completePanel);
});

test('selects a loading Naver side layer instead of unrelated booking-list body text', () => {
  const selected = selectNaverCancelPanelText({
    sideLayers: ['예약 취소 닫기 로딩중'],
    reservationContainers: [],
    bodyText: '예약 0건 조회된 예약내역이 없습니다',
  }, '1327441965');

  assert.equal(selected, '예약 취소 닫기 로딩중');
});

test('classifies a visible but still-loading Naver cancel panel as transient', () => {
  const result = classifyNaverCancelPanelText(
    '예약 취소 닫기 로딩중',
    cancelTask,
    '1327441965',
  );

  assert.equal(result.ok, false);
  assert.equal(result.loading, true);
  assert.equal(result.state, 'loading');
});

test('waits through Naver cancel-panel loading until the exact reservation is visible', async () => {
  const snapshots = [
    '예약 취소 닫기 로딩중',
    '확정 예약번호 1327441965 C홀 이용일 2026. 8. 20. 오후 1:00 ~ 오후 2:00',
  ];
  let readIndex = 0;
  const page = {
    evaluate: async () => ({
      sideLayers: [snapshots[Math.min(readIndex++, snapshots.length - 1)]],
      reservationContainers: [],
      bodyText: '예약 0건 조회된 예약내역이 없습니다',
    }),
    waitForTimeout: async () => {},
  };

  const result = await waitForNaverCancelPanelIdentity(page, cancelTask, '1327441965', {
    timeoutMs: 100,
    pollMs: 1,
  });

  assert.equal(result.state, 'ready');
  assert.equal(result.verification.ok, true);
  assert.equal(result.loadingObserved, true);
  assert.equal(readIndex, 2);
});

test('returns a retryable loading timeout before any cancel-panel identity is accepted', async () => {
  const page = {
    evaluate: async () => ({
      sideLayers: ['예약 취소 닫기 로딩중'],
      reservationContainers: [],
      bodyText: '예약 0건 조회된 예약내역이 없습니다',
    }),
    waitForTimeout: async () => {},
  };

  const result = await waitForNaverCancelPanelIdentity(page, cancelTask, '1327441965', {
    timeoutMs: 0,
  });

  assert.equal(result.state, 'loading-timeout');
  assert.equal(result.verification.ok, false);
  assert.equal(result.timedOut, true);
});

test('keeps a fully loaded wrong Naver reservation as an identity mismatch', async () => {
  const page = {
    evaluate: async () => ({
      sideLayers: ['확정 예약번호 9999999999 A홀 이용일 2026. 8. 21. 오후 3:00 ~ 오후 4:00'],
      reservationContainers: [],
      bodyText: '',
    }),
    waitForTimeout: async () => {},
  };

  const result = await waitForNaverCancelPanelIdentity(page, cancelTask, '1327441965', {
    timeoutMs: 0,
  });

  assert.equal(result.state, 'mismatch');
  assert.equal(result.verification.ok, false);
  assert.equal(result.verification.loading, false);
});

test('reads the exact KST hours of a Naver audit across midnight and rejects incomplete evidence', async () => {
  const task = { roomKey: 'b', date: '2099-12-13', startTime: '23:00', endTime: '02:00' };
  const blocked = { isBusinessPeriod: true, isSalePeriod: false, hasDetailTime: false,
    stock: 0, remainingBookingCount: 0, requestedBookingCount: 0, confirmedBookingCount: 0 };
  const body = { bizItemId: 6260688, name: 'B홀 (연습실)', status: {
    '2099-12-13T23:00:00+09:00': blocked,
    '2099-12-14T00:00:00+09:00': { ...blocked, isSalePeriod: true, stock: 1, remainingBookingCount: 1 },
  } };
  const context = { request: { async get(href) {
    const url = new URL(href);
    assert.equal(url.pathname, '/api/businesses/1257912/biz-items/6260688/booking-status');
    assert.equal(url.searchParams.get('startDate'), '2099-12-12T15:00:00.000Z');
    assert.equal(url.searchParams.get('endDate'), '2099-12-13T15:00:00.000Z');
    return { ok: () => true, json: async () => body, dispose: async () => {} };
  } } };
  const inspect = () => inspectNaverAvailability(context, task, { auditViaApi: true });
  assert.deepEqual((await inspect()).slots.map((slot) => slot.status), ['suspended', 'available', 'unknown']);
  const occupied = { ...blocked, isSalePeriod: true, stock: 1 };
  body.status['2099-12-14T00:00:00+09:00'] = { ...occupied, confirmedBookingCount: 1 };
  body.status['2099-12-14T01:00:00+09:00'] = occupied;
  assert.deepEqual((await inspect()).slots.map((slot) => slot.status), ['suspended', 'confirmed', 'soldout']);
  body.name = 'D홀';
  assert.equal((await inspect()).status, 'failed');
  body.name = 'B홀';
  body.bizItemId = 6260750;
  assert.equal((await inspect()).status, 'failed');
});
