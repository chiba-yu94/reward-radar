import {deadlineLabel, deadlineExpiry, japanDaysLeft} from './deadlines.mjs';

const canonical = 'https://freebietrail.com';
const aliases = new Set(['www.freebietrail.com', 'reward-radar.rewardradar42.workers.dev']);

function liveHeaders(response) {
  const headers = new Headers(response.headers);
  for (const name of ['etag','last-modified','content-length','content-encoding']) headers.delete(name);
  headers.set('cache-control','no-store');
  return headers;
}

function liveAsset(response, path, lang, now) {
  if (response.status !== 200) return response;
  if (path === '/opportunities.json') {
    return response.json().then(data => {
      // An early close and a temporarily missing entry have different meanings for saved rounds.
      data.ended_rounds ??= [];
      data.records = data.records.filter(row => {
        if (deadlineExpiry(row) > now && row.availability !== 'ended') {
          if (row.email_only_entry?.status === 'confirmed' && !(Date.parse(row.email_only_entry.valid_until) > now))
            row.email_only_entry = {status:'unconfirmed',source_url:null,checked_at:null,valid_until:null};
          return true;
        }
        data.ended_rounds.push({id:row.id, round_id:row.round_id});
        return false;
      });
      return Response.json(data,{headers:liveHeaders(response)});
    });
  }
  if (!lang || !response.headers.get('content-type')?.includes('text/html')) return response;
  let countryCount = 0;
  let emailCount = 0;
  const html = new HTMLRewriter()
    .on('[data-country-record]',{element(el) {
      const until = el.getAttribute('data-country-until');
      if (until && Number(until) <= now) el.remove();
      else countryCount++;
    }})
    .on('[data-country-empty]',{element(el) {
      if (countryCount) el.setAttribute('hidden','');
      else el.removeAttribute('hidden');
    }})
    .on('[data-email-match]',{element(el) {
      const end = el.getAttribute('data-expiring');
      if (!end || Date.parse(end) > now) emailCount++;
    }})
    .on('[data-email-empty]',{element(el) {
      if (emailCount) el.setAttribute('hidden','');
      else el.removeAttribute('hidden');
    }})
    .on('[data-expiring], [data-record][data-deadline], [data-open-until]',{element(el) {
      const end = el.getAttribute('data-expiring') || el.getAttribute('data-deadline') || el.getAttribute('data-open-until');
      if (end && Date.parse(end) <= now) el.remove();
    }})
    .on('[data-remaining-day]',{element(el) {
      const at = el.getAttribute('data-remaining-at');
      const zone = el.getAttribute('data-remaining-zone');
      const spec = at ? {deadline_at:at,deadline_timezone:zone}
        : {deadline_date:el.getAttribute('data-remaining-day'),deadline_calendar_timezone:zone};
      const label = japanDaysLeft(spec,now);
      el.setInnerContent(label);
      if (label) el.removeAttribute('hidden');
      else el.setAttribute('hidden','');
    }})
    .on('[data-deadline-date]',{element(el) {
      const spec = {deadline_date:el.getAttribute('data-deadline-date'),deadline_calendar_timezone:el.getAttribute('data-deadline-zone')};
      el.setInnerContent(deadlineLabel(spec,lang,now));
    }})
    .on('[data-closed-at], [data-quest-ended-notice]',{element(el) {
      const end = el.getAttribute('data-closed-at') || el.getAttribute('data-quest-ended-notice');
      if (Date.parse(end) <= now) {
        el.removeAttribute('hidden');
        if (el.hasAttribute('data-closed-at')) el.setInnerContent(lang === 'ja' ? '受付終了' : 'Entries closed');
      }
    }});
  return html.transform(new Response(response.body,{headers:liveHeaders(response)}));
}

export default {
  fetch(request, env) {
    const url = new URL(request.url);
    if (env.SITE_ORIGIN === canonical && (aliases.has(url.hostname) ||
        url.hostname === 'freebietrail.com' && url.protocol === 'http:')) {
      const destination = new URL(canonical);
      destination.pathname = url.pathname;
      destination.search = url.search;
      return Response.redirect(destination, 301);
    }
    if (/^\/(ja|en)$/.test(url.pathname)) {
      url.pathname += '/';
      return Response.redirect(url.href,308);
    }
    const lang = url.pathname === '/' ? 'ja' : /^\/(ja|en)\/(?:[^.]*\/)?$/.exec(url.pathname)?.[1];
    const isLive = request.method === 'GET' && (lang || url.pathname === '/opportunities.json');
    let input = request;
    if (isLive && (request.headers.has('if-none-match') || request.headers.has('if-modified-since'))) {
      input = new Request(request);
      input.headers.delete('if-none-match');
      input.headers.delete('if-modified-since');
    }
    const finish = response => {
      if (!url.search) return response;
      const output = new Response(response.body,response);
      output.headers.set('X-Robots-Tag','noindex, follow');
      return output;
    };
    const transform = response => {
      const localClock = ['127.0.0.1','localhost'].includes(url.hostname) && env.LOCAL_QA_NOW;
      const output = isLive ? liveAsset(response,url.pathname,lang,localClock ? Date.parse(localClock) : Date.now()) : response;
      return output instanceof Promise ? output.then(finish) : finish(output);
    };
    const asset = env.ASSETS.fetch(input);
    return asset instanceof Promise ? asset.then(transform) : transform(asset);
  },
};
