import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from '../src/config/queryClient.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.resolve(__dirname, '..');

describe('LINKORA — Feature 46: Content Calendar UI, Views, Navigation & Filters', () => {
  let vite;
  let ContentCalendarPage;
  let getCalendarGrid;
  let navigateCalendarDate;
  let filterCalendarEvents;
  let formatDateKeyInTimeZone;
  let ToastProvider;
  let AuthProvider;
  let WebsiteProvider;

  before(async () => {
    vite = await createServer({
      root: clientRoot,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent'
    });

    ({
      ContentCalendarPage,
      getCalendarGrid,
      navigateCalendarDate,
      filterCalendarEvents,
      formatDateKeyInTimeZone
    } = await vite.ssrLoadModule('/src/pages/ContentCalendarPage.jsx'));
    ({ ToastProvider } = await vite.ssrLoadModule('/src/context/ToastContext.jsx'));
    ({ AuthProvider } = await vite.ssrLoadModule('/src/context/AuthContext.jsx'));
    ({ WebsiteProvider } = await vite.ssrLoadModule('/src/context/WebsiteContext.jsx'));
  });

  after(async () => {
    if (vite) {
      await vite.close();
    }
  });

  function wrapProviders(node) {
    return React.createElement(
      QueryClientProvider,
      { client: queryClient },
      React.createElement(
        ToastProvider,
        null,
        React.createElement(
          AuthProvider,
          null,
          React.createElement(
            WebsiteProvider,
            null,
            React.createElement(MemoryRouter, null, node)
          )
        )
      )
    );
  }

  it('builds Month & Week calendar grids and navigates previous, next, and Today periods accurately', () => {
    const anchor = new Date(2027, 4, 15, 12, 0, 0); // May 15, 2027
    const monthGrid = getCalendarGrid(anchor, 'month');
    assert.equal(monthGrid.heading, 'May 2027');
    assert.ok(monthGrid.days.length >= 35 && monthGrid.days.length % 7 === 0);
    assert.equal(monthGrid.days[0].date.getDay(), 0); // Starts on Sunday

    const weekGrid = getCalendarGrid(anchor, 'week');
    assert.equal(weekGrid.days.length, 7);
    assert.match(weekGrid.heading, /May/);

    const nextMonth = navigateCalendarDate(anchor, 'month', 'next');
    assert.equal(nextMonth.getMonth(), 5); // June
    const prevMonth = navigateCalendarDate(anchor, 'month', 'prev');
    assert.equal(prevMonth.getMonth(), 3); // April

    const nextWeek = navigateCalendarDate(anchor, 'week', 'next');
    assert.equal(nextWeek.getDate(), 22);
    const prevWeek = navigateCalendarDate(anchor, 'week', 'prev');
    assert.equal(prevWeek.getDate(), 8);

    // Date-key timezone mapping shifts UTC late-night into next calendar day for Asia/Kolkata
    assert.equal(formatDateKeyInTimeZone('2027-05-20T20:00:00.000Z', 'UTC'), '2027-05-20');
    assert.equal(formatDateKeyInTimeZone('2027-05-20T20:00:00.000Z', 'Asia/Kolkata'), '2027-05-21');
  });

  it('filters calendar events cleanly by platform, status, and hides cancelled schedules by default', () => {
    const sampleEvents = [
      { _id: '1', platform: 'wordpress', status: 'scheduled', articleTitle: 'WP Scheduled' },
      { _id: '2', platform: 'custom_api', status: 'published', articleTitle: 'API Published' },
      { _id: '3', platform: 'wordpress', status: 'failed', articleTitle: 'WP Failed' },
      { _id: '4', platform: 'wordpress', status: 'cancelled', articleTitle: 'WP Cancelled' }
    ];

    const defaultVisible = filterCalendarEvents(sampleEvents);
    assert.equal(defaultVisible.length, 3);
    assert.equal(defaultVisible.some((e) => e.status === 'cancelled'), false);

    const wpPublished = filterCalendarEvents(sampleEvents, {
      platformFilter: 'wordpress',
      statusFilter: 'failed'
    });
    assert.equal(wpPublished.length, 1);
    assert.equal(wpPublished[0]._id, '3');

    const withCancelled = filterCalendarEvents(sampleEvents, { showCancelled: true });
    assert.equal(withCancelled.length, 4);
  });

  it('renders Monthly, Weekly, Empty, and Error states cleanly without breaking navigation', () => {
    const events = [
      {
        _id: 's1',
        articleId: 'a1',
        articleTitle: 'SEO Link Velocity Guide',
        platform: 'wordpress',
        destinationName: 'Primary WP Blog',
        status: 'scheduled',
        scheduledFor: '2027-05-20T13:00:00.000Z',
        timezone: 'UTC'
      },
      {
        _id: 's2',
        articleId: 'a2',
        articleTitle: 'Custom API Delivery',
        platform: 'custom_api',
        destinationName: 'Headless CMS',
        status: 'failed',
        scheduledFor: '2027-05-21T10:00:00.000Z',
        timezone: 'UTC'
      }
    ];

    const monthHtml = renderToStaticMarkup(
      wrapProviders(
        React.createElement(ContentCalendarPage, {
          initialEvents: events,
          initialViewMode: 'month',
          initialAnchorDate: '2027-05-15T12:00:00.000Z'
        })
      )
    );
    assert.match(monthHtml, /Content Calendar/);
    assert.match(monthHtml, /May 2027/);
    assert.match(monthHtml, /SEO Link Velocity Guide/);
    assert.match(monthHtml, /Primary WP Blog/);
    assert.match(monthHtml, /Custom API Delivery/);
    assert.match(monthHtml, /All Platforms/);

    const weekHtml = renderToStaticMarkup(
      wrapProviders(
        React.createElement(ContentCalendarPage, {
          initialEvents: events,
          initialViewMode: 'week',
          initialAnchorDate: '2027-05-20T12:00:00.000Z'
        })
      )
    );
    assert.match(weekHtml, /SEO Link Velocity Guide/);

    const emptyHtml = renderToStaticMarkup(
      wrapProviders(
        React.createElement(ContentCalendarPage, {
          initialEvents: [],
          initialViewMode: 'month',
          initialAnchorDate: '2027-05-15T12:00:00.000Z'
        })
      )
    );
    assert.match(emptyHtml, /No scheduled articles in this month view/);

    const errorHtml = renderToStaticMarkup(
      wrapProviders(
        React.createElement(ContentCalendarPage, {
          initialEvents: null,
          initialLoading: false,
          initialError: 'Failed loading schedules.'
        })
      )
    );
    assert.match(errorHtml, /Failed loading schedules\.|No active website selected/);
  });
});
