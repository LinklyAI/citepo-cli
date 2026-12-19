import { z } from 'zod'

/**
 * Third-party integrations (analytics, support widgets) configured in blog.json.
 *
 * Users give IDs only; the install snippet for each provider is generated here from the
 * provider's official docs. Arbitrary script injection is intentionally not supported.
 * Key and property names follow Mintlify's `integrations` field where Mintlify has one.
 */

/** PostHog config snapshot date from the current official web snippet. */
const POSTHOG_DEFAULTS = '2026-08-30'

const httpsUrl = z
  .string()
  .url()
  .refine((value) => value.startsWith('https://'), 'must start with https://')

const hostname = z
  .string()
  .regex(
    /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i,
    'must be a hostname without https://, e.g. plausible.example.com',
  )

const Ga4Schema = z
  .object({
    measurementId: z.string().regex(/^G-[A-Z0-9]+$/, 'must look like G-XXXXXXXXXX'),
  })
  .strict()

const PosthogSchema = z
  .object({
    apiKey: z.string().regex(/^phc_[A-Za-z0-9]+$/, 'must start with phc_'),
    apiHost: httpsUrl.default('https://us.i.posthog.com'),
    sessionRecording: z.boolean().default(true),
  })
  .strict()

const PlausibleSchema = z
  .object({
    scriptId: z.string().regex(/^pa-[A-Za-z0-9_-]+$/, 'must look like pa-XXXXXXXX'),
    server: hostname.default('plausible.io'),
  })
  .strict()

const UmamiSchema = z
  .object({
    websiteId: z.string().uuid('must be the website ID (a UUID)'),
    scriptUrl: httpsUrl.default('https://cloud.umami.is/script.js'),
  })
  .strict()

const INTERCOM_API_BASE = {
  us: 'https://api-iam.intercom.io',
  eu: 'https://api-iam.eu.intercom.io',
  au: 'https://api-iam.au.intercom.io',
} as const

const IntercomSchema = z
  .object({
    appId: z.string().regex(/^[A-Za-z0-9]{6,}$/, 'must be the workspace ID'),
    region: z.enum(['us', 'eu', 'au']).default('us'),
  })
  .strict()

export const IntegrationsSchema = z
  .object({
    ga4: Ga4Schema.optional(),
    posthog: PosthogSchema.optional(),
    plausible: PlausibleSchema.optional(),
    umami: UmamiSchema.optional(),
    intercom: IntercomSchema.optional(),
  })
  .strict()

export type Integrations = z.infer<typeof IntegrationsSchema>

/** A JS string literal that is safe inside an inline script. */
function jsString(value: string): string {
  return JSON.stringify(value).replace(/</g, '\\u003c')
}

/** A value that is safe inside a double-quoted HTML attribute. */
function attr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function ga4(config: z.infer<typeof Ga4Schema>): string {
  const src = `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(config.measurementId)}`
  return [
    `<script async src="${attr(src)}"></script>`,
    `<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());</script>`,
  ].join('\n')
}

// Official PostHog loader stub, kept verbatim except for whitespace.
const POSTHOG_LOADER =
  '!function(t,e){var o,n,p,r;e.__SV||(window.posthog=e,e._i=[],e.init=function(i,s,a){function g(t,e){var o=e.split(".");2==o.length&&(t=t[o[0]],e=o[1]),t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}}(p=t.createElement("script")).type="text/javascript",p.crossOrigin="anonymous",p.async=!0,p.src=s.api_host.replace(".i.posthog.com","-assets.i.posthog.com")+"/static/array.js",(r=t.getElementsByTagName("script")[0]).parentNode.insertBefore(p,r);var u=e;for(void 0!==a?u=e[a]=[]:a="posthog",u.people=u.people||[],Object.defineProperty(u,"toString",{configurable:!0,enumerable:!0,writable:!0,value:function(t){var e="posthog";return"posthog"!==a&&(e+="."+a),t||(e+=" (stub)"),e}}),Object.defineProperty(u.people,"toString",{configurable:!0,enumerable:!0,writable:!0,value:function(){return u.toString(1)+".people (stub)"}}),o="init capture register register_once register_for_session unregister unregister_for_session getFeatureFlag getFeatureFlagResult isFeatureEnabled reloadFeatureFlags updateEarlyAccessFeatureEnrollment getEarlyAccessFeatures on onFeatureFlags onSessionId getSurveys getActiveMatchingSurveys renderSurvey canRenderSurvey getNextSurveyStep identify setPersonProperties group resetGroups setPersonPropertiesForFlags resetPersonPropertiesForFlags setGroupPropertiesForFlags resetGroupPropertiesForFlags reset get_distinct_id getGroups get_session_id get_session_replay_url alias set_config startSessionRecording stopSessionRecording sessionRecordingStarted captureException loadToolbar get_property getSessionProperty createPersonProfile opt_in_capturing opt_out_capturing has_opted_in_capturing has_opted_out_capturing clear_opt_in_out_capturing debug".split(" "),n=0;n<o.length;n++)g(u,o[n]);e._i.push([i,s,a])},e.__SV=1)}(document,window.posthog||[]);'

function posthog(config: z.infer<typeof PosthogSchema>): string {
  const options = [
    `api_host:${jsString(config.apiHost.replace(/\/+$/, ''))}`,
    `defaults:${jsString(POSTHOG_DEFAULTS)}`,
    ...(config.sessionRecording ? [] : ['disable_session_recording:true']),
  ]
  return `<script>${POSTHOG_LOADER}posthog.init(${jsString(config.apiKey)},{${options.join(',')}});</script>`
}

function plausible(config: z.infer<typeof PlausibleSchema>): string {
  const src = `https://${config.server}/js/${config.scriptId}.js`
  return [
    `<script async src="${attr(src)}"></script>`,
    '<script>window.plausible=window.plausible||function(){(plausible.q=plausible.q||[]).push(arguments)},plausible.init=plausible.init||function(i){plausible.o=i||{}};plausible.init()</script>',
  ].join('\n')
}

function umami(config: z.infer<typeof UmamiSchema>): string {
  return `<script defer src="${attr(config.scriptUrl)}" data-website-id="${attr(config.websiteId)}"></script>`
}

function intercom(config: z.infer<typeof IntercomSchema>): string {
  const appId = jsString(config.appId)
  return [
    `<script>window.intercomSettings={api_base:${jsString(INTERCOM_API_BASE[config.region])},app_id:${appId}};</script>`,
    `<script>(function(){var w=window;var ic=w.Intercom;if(typeof ic==="function"){ic('update',w.intercomSettings);}else{var d=document;var i=function(){i.c(arguments);};i.q=[];i.c=function(args){i.q.push(args);};w.Intercom=i;var l=function(){var s=d.createElement('script');s.type='text/javascript';s.async=true;s.src='https://widget.intercom.io/widget/'+${appId};var x=d.getElementsByTagName('script')[0];x.parentNode.insertBefore(s,x);};if(document.readyState==='complete'){l();}else if(w.attachEvent){w.attachEvent('onload',l);}else{w.addEventListener('load',l,false);}}})();</script>`,
  ].join('\n')
}

export interface IntegrationTags {
  /** HTML for the end of `<head>`. */
  head: string
  /** HTML for just before `</body>`. */
  bodyEnd: string
}

/**
 * Build the script tags for the configured integrations.
 * Placement follows each provider's docs: analytics in `<head>`, Intercom before `</body>`.
 */
export function renderIntegrations(integrations: Integrations | undefined): IntegrationTags {
  if (!integrations) return { head: '', bodyEnd: '' }
  const head: string[] = []
  const bodyEnd: string[] = []
  if (integrations.ga4) head.push(ga4(integrations.ga4))
  if (integrations.posthog) head.push(posthog(integrations.posthog))
  if (integrations.plausible) head.push(plausible(integrations.plausible))
  if (integrations.umami) head.push(umami(integrations.umami))
  if (integrations.intercom) bodyEnd.push(intercom(integrations.intercom))
  return { head: head.join('\n'), bodyEnd: bodyEnd.join('\n') }
}
