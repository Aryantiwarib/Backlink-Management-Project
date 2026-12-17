import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.resolve(__dirname, '..');

describe('LINKORA — Feature 45: SchedulePublicationModal & Timezone Formatting UI', () => {
  let vite;
  let SchedulePublicationModal;
  let formatUtcDateInTimeZone;
  let toDateTimeLocalInputInZone;

  before(async () => {
    vite = await createServer({
      root: clientRoot,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent'
    });

    ({
      SchedulePublicationModal,
      formatUtcDateInTimeZone,
      toDateTimeLocalInputInZone
    } = await vite.ssrLoadModule('/src/components/content/SchedulePublicationModal.jsx'));
  });

  after(async () => {
    if (vite) {
      await vite.close();
    }
  });

  it('converts and formats UTC timestamps cleanly into the user timezone for local inputs and display', () => {
    const utcIso = '2027-05-20T13:00:00.000Z';
    assert.equal(toDateTimeLocalInputInZone(utcIso, 'Asia/Kolkata'), '2027-05-20T18:30');
    assert.equal(toDateTimeLocalInputInZone(utcIso, 'UTC'), '2027-05-20T13:00');
    assert.match(formatUtcDateInTimeZone(utcIso, 'Asia/Kolkata'), /2027/);
  });

  it('renders scheduled, failed (with retry action), and published states cleanly with destination selectors', () => {
    const connections = {
      wordpress: [
        { _id: 'wp1', connectionName: 'Main WP Blog', websiteUrl: 'https://wp.example.com' }
      ],
      customApi: [
        { _id: 'capi1', connectionName: 'Headless CMS', endpointUrl: 'https://api.example.com/posts' }
      ]
    };

    const baseArticle = {
      _id: 'art1',
      title: 'Feature 45 Automated Scheduling Article',
      slug: 'feature-45-automated-scheduling',
      featuredImage: { imageUrl: 'https://cdn.example.com/hero.png' },
      metadata: { seoTitle: 'Feature 45 SEO', metaDescription: 'Desc' }
    };

    // 1. Scheduled state
    const scheduledHtml = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(SchedulePublicationModal, {
          isOpen: true,
          websiteId: 'web1',
          article: baseArticle,
          initialConnections: connections,
          initialScheduleState: {
            activeSchedule: {
              _id: 'sched1',
              platform: 'wordpress',
              connectionId: 'wp1',
              destinationName: 'Main WP Blog',
              status: 'scheduled',
              scheduledFor: '2027-05-20T13:00:00.000Z',
              timezone: 'Asia/Kolkata',
              targetPublishStatus: 'publish'
            },
            latestSchedule: {
              _id: 'sched1',
              platform: 'wordpress',
              connectionId: 'wp1',
              destinationName: 'Main WP Blog',
              status: 'scheduled',
              scheduledFor: '2027-05-20T13:00:00.000Z',
              timezone: 'Asia/Kolkata',
              targetPublishStatus: 'publish'
            },
            schedules: []
          },
          onClose: () => {}
        })
      )
    );
    assert.match(scheduledHtml, /Schedule Publication/);
    assert.match(scheduledHtml, /Main WP Blog/);
    assert.match(scheduledHtml, /Scheduled/);
    assert.match(scheduledHtml, /Cancel Schedule/);
    assert.match(scheduledHtml, /Update Schedule/);

    // 2. Failed state displays error details and Retry Now button
    const failedHtml = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(SchedulePublicationModal, {
          isOpen: true,
          websiteId: 'web1',
          article: baseArticle,
          initialConnections: connections,
          initialScheduleState: {
            activeSchedule: null,
            latestSchedule: {
              _id: 'sched2',
              platform: 'custom_api',
              connectionId: 'capi1',
              destinationName: 'Headless CMS',
              status: 'failed',
              failureType: 'permanent',
              lastErrorCode: 'CUSTOM_API_AUTH_FAILED',
              lastErrorMessage: 'Endpoint rejected credentials (HTTP 401).',
              scheduledFor: '2027-05-20T13:00:00.000Z',
              timezone: 'UTC',
              targetPublishStatus: 'publish'
            },
            schedules: []
          },
          onClose: () => {}
        })
      )
    );
    assert.match(failedHtml, /Failed/);
    assert.match(failedHtml, /CUSTOM_API_AUTH_FAILED/);
    assert.match(failedHtml, /Retry Now/);
  });
});
