const brand=`<svg viewBox="0 0 34 32" aria-hidden="true"><defs><linearGradient id="sun" x1="0" x2=".84" y1=".2" y2=".9"><stop stop-color="#ffdb91"/><stop offset="1" stop-color="#ff9456"/></linearGradient></defs><path d="M4 8Q4 2 10 4L28 13Q33 16 28 19L10 28Q4 30 4 24L4 23L19 16L4 17Z" fill="url(#sun)"/><path d="M1 20.5L11.7 19.9L1 25.2Z" fill="#ffbd79"/></svg>`;
function icon(name,n=22){const p={bell:'<path d="M18 8a6 6 0 1 0-12 0c0 7-2 8-2 8h16s-2-1-2-8"/><path d="M10.3 21a2 2 0 0 0 3.4 0"/>',
    home:'<path d="M9.8 3.6a3.7 3.7 0 0 1 4.4 0l6 4.8a3 3 0 0 1 1.1 2.4V18a3.2 3.2 0 0 1-3.2 3.1H5.9A3.2 3.2 0 0 1 2.7 18v-7.2a3 3 0 0 1 1.1-2.4Z"/><path d="M9.1 17.3h5.8"/>',
    library:'<rect x="3" y="3" height="7.7" width="7.7" rx="2.3"/><rect x="13.3" y="3" height="7.7" width="7.7" rx="2.3"/><rect x="3" y="13.3" height="7.7" width="7.7" rx="2.3"/><rect x="13.3" y="13.3" height="7.7" width="7.7" rx="2.3"/>',
    grid3:'<rect x="3" y="3" width="18" height="18" rx="2.3"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/>',
    card:'<rect x="3" y="4.6" width="18" height="14.8" rx="2.3"/><path d="M7.4 9.8h9.2M7.4 14.2h5.6"/>',
    player:'<rect x="2" y="4.2" width="20" height="15.6" rx="4"/>'+triangle(0.49),
    me:'<circle cx="12" cy="7.6" r="4.6"/><path d="M3.7 21c0-4.3 3.6-6.8 8.3-6.8s8.3 2.5 8.3 6.8"/>',
    search:'<circle cx="10.4" cy="10.4" r="7.4"/><path d="m16 16 5 5"/>',
    next:'<path d="m9 5 7 7-7 7"/>', back:'<path d="m15 5-7 7 7 7"/>',down:'<path d="m5 9 7 7 7-7"/>',plus:'<path d="M5 12h14M12 5v14"/>',x:'<path d="m6 6 12 12M6 18 18 6"/>',
    like:'<path d="M12 20.6 4 13C-2 6.7 6 0 12 6.2 18 0 26 6.7 20 13Z"/>',
    yes:'<path d="m4 12 5 5L20 6"/>',play:triangle(.92),saved:'<path d="M5.2 20.7V5.6A2.6 2.6 0 0 1 7.8 3h8.4a2.6 2.6 0 0 1 2.6 2.6v15.1L12 16.6Z"/>',
    file:'<path d="M2.1 8.5V6A2 2 0 0 1 4 4h5l2.5 3H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z"/><path d="M2 10h20"/>',
    link:'<path d="M14.2 8.4 9.8 12.8M8 7.4l3-3a5.6 5.6 0 0 1 8 8l-2.4 2.4M16 16.6l-3 3a5.6 5.6 0 0 1-8-8l2.4-2.4"/>',
    full:'<path d="M3 9V4h5M16 4h5v5M3 15v5h5M16 20h5v-5"/>',clock:'<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
    info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7v.4"/>',replay:'<path d="M3.3 9a9 9 0 1 1 .8 8M3 3v6h6"/>'};return `<svg width="${n}" height="${n}" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.85" fill="none" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${p[name]||''}</svg>`}
function triangle(s){return `<path transform="translate(12 12) scale(${s}) translate(-12 -12)" fill="currentColor" stroke="currentColor" d="M6 4.5q0-2.3 2.3-1.2l12 7.3q2 1.4 0 2.8l-12 7.3Q6 21.8 6 19.5Z"/>`}
