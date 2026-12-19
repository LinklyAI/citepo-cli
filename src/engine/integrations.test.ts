import { describe, it, expect } from 'vitest'
import { ZodError } from 'zod'
import { validateBlogConfig } from './config.js'
import { renderIntegrations } from './integrations.js'

function render(integrations: unknown) {
  return renderIntegrations(validateBlogConfig({ name: 'test', integrations }).integrations)
}

describe('integrations config', () => {
  it('is optional', () => {
    expect(validateBlogConfig({ name: 'test' }).integrations).toBeUndefined()
    expect(renderIntegrations(undefined)).toEqual({ head: '', bodyEnd: '' })
  })

  it('accepts several providers at once and applies defaults', () => {
    const config = validateBlogConfig({
      name: 'test',
      integrations: {
        ga4: { measurementId: 'G-ABC123' },
        posthog: { apiKey: 'phc_abc123' },
        plausible: { scriptId: 'pa-egYOCIzzYzPL9v6GHLc-7' },
        umami: { websiteId: '94db1cb1-74f4-4a40-ad6c-962362670409' },
        intercom: { appId: 'ecahpwf5' },
      },
    })
    expect(config.integrations?.posthog).toEqual({
      apiKey: 'phc_abc123',
      apiHost: 'https://us.i.posthog.com',
      sessionRecording: true,
    })
    expect(config.integrations?.plausible?.server).toBe('plausible.io')
    expect(config.integrations?.umami?.scriptUrl).toBe('https://cloud.umami.is/script.js')
    expect(config.integrations?.intercom?.region).toBe('us')
  })

  it.each([
    ['unknown provider', { custom: { script: 'alert(1)' } }],
    ['unknown property', { ga4: { measurementId: 'G-ABC123', script: 'x' } }],
    ['malformed GA4 ID', { ga4: { measurementId: 'UA-123' } }],
    ['script in an ID', { ga4: { measurementId: 'G-1"></script><script>alert(1)' } }],
    ['PostHog key without phc_', { posthog: { apiKey: 'abc' } }],
    ['PostHog host over http', { posthog: { apiKey: 'phc_a', apiHost: 'http://x.example.com' } }],
    ['Plausible server with scheme', { plausible: { scriptId: 'pa-a', server: 'https://p.io' } }],
    ['Umami ID that is not a UUID', { umami: { websiteId: 'abc' } }],
    ['unknown Intercom region', { intercom: { appId: 'ecahpwf5', region: 'cn' } }],
  ])('rejects %s', (_label, integrations) => {
    expect(() => validateBlogConfig({ name: 'test', integrations })).toThrow(ZodError)
  })
})

describe('renderIntegrations', () => {
  it('renders GA4 in the head with the current Google tag snippet', () => {
    const { head, bodyEnd } = render({ ga4: { measurementId: 'G-ABC123' } })
    expect(head).toContain(
      '<script async src="https://www.googletagmanager.com/gtm.js?id=G-ABC123"></script>',
    )
    expect(head).toContain("gtag('js',new Date());")
    expect(bodyEnd).toBe('')
  })

  it('renders PostHog with host, defaults and optional replay switch', () => {
    const on = render({ posthog: { apiKey: 'phc_abc', apiHost: 'https://e.example.com/' } }).head
    expect(on).toContain(
      'posthog.init("phc_abc",{api_host:"https://e.example.com",defaults:"2026-08-30"});',
    )
    const off = render({ posthog: { apiKey: 'phc_abc', sessionRecording: false } }).head
    expect(off).toContain('disable_session_recording:true')
    expect(off.match(/<script>/g)).toHaveLength(1)
  })

  it('renders Plausible from the per-site script ID, cloud or self-hosted', () => {
    expect(render({ plausible: { scriptId: 'pa-abc' } }).head).toContain(
      '<script async src="https://plausible.io/js/pa-abc.js"></script>',
    )
    expect(
      render({ plausible: { scriptId: 'pa-abc', server: 'stats.example.com' } }).head,
    ).toContain('src="https://stats.example.com/js/pa-abc.js"')
  })

  it('renders Umami with the website ID', () => {
    const id = '94db1cb1-74f4-4a40-ad6c-962362670409'
    expect(render({ umami: { websiteId: id } }).head).toBe(
      `<script defer src="https://cloud.umami.is/script.js" data-website-id="${id}"></script>`,
    )
  })

  it('renders Intercom before </body> with the regional API base', () => {
    const { head, bodyEnd } = render({ intercom: { appId: 'ecahpwf5', region: 'eu' } })
    expect(head).toBe('')
    expect(bodyEnd).toContain('api_base:"https://api-iam.eu.intercom.io",app_id:"ecahpwf5"')
    expect(bodyEnd).toContain('s.src=\'https://widget.intercom.io/widget/\'+"ecahpwf5"')
  })

  it('escapes attribute values in URLs', () => {
    const head = render({
      umami: {
        websiteId: '94db1cb1-74f4-4a40-ad6c-962362670409',
        scriptUrl: 'https://u.example.com/s.js?a=1&b="2"',
      },
    }).head
    expect(head).toContain('src="https://u.example.com/s.js?a=1&amp;b=&quot;2&quot;"')
  })
})
