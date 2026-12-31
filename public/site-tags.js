// Google Tag Manager loader. A classic script, first in <head>; the event plan is in docs/ANALYTICS.md.
(() => {
  const CONTAINER_ID = 'GTM-PK3C7KPB';
  // Only the public site: not local runs, other hosts or a Discord Activity (its proxy host, or a page opened with frame_id).
  const here = new URL(location.href);
  if (here.hostname !== 'checkers.jevplay.games' || here.searchParams.has('frame_id')) return;
  window.dataLayer = window.dataLayer || [];
  function gtag() { window.dataLayer.push(arguments); }

  const ads = { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' };
  gtag('consent', 'default', { ...ads, analytics_storage: 'granted' });
  gtag('consent', 'default', { ...ads, analytics_storage: 'denied', region: [
    'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL',
    'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE', 'IS', 'LI', 'NO', 'GB', 'CH'] });

  // The address can hold a one-time Discord launch token, so only campaign parameters are kept.
  const campaign = new URLSearchParams([...here.searchParams].filter(([key]) => key.startsWith('utm_'))).toString();
  let referrer = '';
  try {
    const from = new URL(document.referrer);
    referrer = from.origin === here.origin ? from.origin + from.pathname : from.origin;
  } catch {} // no referrer
  const page = { page_location: here.origin + here.pathname + (campaign ? '?' + campaign : ''), page_referrer: referrer };
  gtag('set', page); // the first hit of this GA4 stream ignores the container's settings
  window.dataLayer.push(page);

  window.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' });
  const script = document.createElement('script');
  script.async = true;
  script.src = 'https://www.googletagmanager.com/gtm.js?id=' + CONTAINER_ID;
  document.head.append(script);
})();
