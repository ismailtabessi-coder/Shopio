(function () {
  'use strict';
  var COUNTRIES = {
    US: 'United States', GB: 'United Kingdom', CA: 'Canada', AU: 'Australia', DE: 'Germany', FR: 'France',
    IT: 'Italy', ES: 'Spain', NL: 'Netherlands', BE: 'Belgium', CH: 'Switzerland', AT: 'Austria', SE: 'Sweden',
    PL: 'Poland', AE: 'United Arab Emirates', SA: 'Saudi Arabia', IN: 'India', JP: 'Japan', BR: 'Brazil',
    MX: 'Mexico', TR: 'Türkiye'
  };
  var $ = function (id) { return document.getElementById(id); };
  var form = $('form'), fileInput = $('file'), drop = $('drop'), dropEmpty = $('dropEmpty'),
      preview = $('preview'), previewImg = $('previewImg'), clearBtn = $('clear'), desc = $('desc'),
      country = $('country'), go = $('go'), msg = $('msg'), loading = $('loading'), results = $('results');
  var currentBlob = null;

  // Country list, default guessed from the browser language (e.g. en-US -> US)
  var guess = ((navigator.language || 'en-US').split('-')[1] || 'US').toUpperCase();
  if (!COUNTRIES[guess]) guess = 'US';
  Object.keys(COUNTRIES).forEach(function (c) {
    var o = document.createElement('option'); o.value = c; o.textContent = COUNTRIES[c];
    if (c === guess) o.selected = true; country.appendChild(o);
  });
  try { var saved = localStorage.getItem('shopio_country'); if (saved && COUNTRIES[saved]) country.value = saved; } catch (e) {}

  function showMsg(t) { msg.textContent = t; msg.hidden = !t; }

  // Resize image to max 1024px JPEG to keep uploads fast and small
  function resize(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var max = 1024, w = img.naturalWidth, h = img.naturalHeight, s = Math.min(1, max / Math.max(w, h));
        var c = document.createElement('canvas'); c.width = Math.round(w * s); c.height = Math.round(h * s);
        var ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        c.toBlob(function (b) { b ? resolve(b) : reject(new Error('resize')); }, 'image/jpeg', 0.85);
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('load')); };
      img.src = url;
    });
  }

  function setFile(file) {
    showMsg('');
    if (!file) return;
    if (!/^image\//.test(file.type)) { showMsg('Please choose an image file (JPG, PNG or WebP).'); return; }
    resize(file).then(function (blob) {
      currentBlob = blob;
      previewImg.src = URL.createObjectURL(blob);
      preview.hidden = false; dropEmpty.hidden = true;
    }).catch(function () {
      showMsg('We could not read this image. Please try another photo (JPG, PNG or WebP).');
    });
  }

  function clearFile() {
    currentBlob = null; fileInput.value = ''; previewImg.removeAttribute('src');
    preview.hidden = true; dropEmpty.hidden = false;
  }

  fileInput.addEventListener('change', function () { setFile(fileInput.files[0]); });
  clearBtn.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); clearFile(); });
  drop.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
  ['dragenter', 'dragover'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
  ['dragleave', 'drop'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
  drop.addEventListener('drop', function (e) { var f = e.dataTransfer && e.dataTransfer.files[0]; if (f) setFile(f); });

  // ---------- rendering (DOM only, no innerHTML with data) ----------
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }

  function card(it, opts) {
    opts = opts || {};
    var a = el('article', 'item' + (opts.best ? ' best' : ''));
    var th = el('div', 'thumb');
    if (it.image) { var im = el('img'); im.src = it.image; im.alt = ''; if (it.thumb && it.thumb !== it.image) im.onerror = function () { im.onerror = null; im.src = it.thumb; }; im.loading = 'lazy'; im.referrerPolicy = 'no-referrer'; th.appendChild(im); }
    a.appendChild(th);
    var b = el('div', 'body');
    b.appendChild(el('span', 'tag' + (opts.best ? ' best' : ''), opts.best ? 'Best deal' : it.matchType));
    b.appendChild(el('div', 'title', it.title));
    var price = it.priceText || (typeof it.price === 'number' ? it.price.toFixed(2) : null);
    b.appendChild(el('div', 'price' + (price ? '' : ' na'), price || 'Price not available'));

    var m1 = el('div', 'meta'); var b1 = el('b', null, 'Rating: ');
    m1.appendChild(b1);
    if (typeof it.rating === 'number') {
      var rv = '★ ' + it.rating.toFixed(1);
      if (typeof it.reviews === 'number') rv += ' (' + it.reviews.toLocaleString() + (it.reviewsLabel ? ' ' + it.reviewsLabel : ' reviews') + ')';
      m1.appendChild(document.createTextNode(rv));
    } else m1.appendChild(document.createTextNode('Not available'));
    b.appendChild(m1);

    var m2 = el('div', 'meta'); m2.appendChild(el('b', null, 'Delivery: '));
    m2.appendChild(document.createTextNode(it.delivery || 'Not available')); b.appendChild(m2);
    var m3 = el('div', 'meta'); m3.appendChild(el('b', null, 'Store: '));
    m3.appendChild(document.createTextNode(it.store || 'Not available')); b.appendChild(m3);

    var link = el('a', 'view' + (it.url ? '' : ' off'), it.url ? 'View deal →' : 'Link not available');
    if (it.url) { link.href = it.url; link.target = '_blank'; link.rel = 'noopener noreferrer sponsored'; }
    b.appendChild(link);
    a.appendChild(b);
    return a;
  }

  function section(title, hint, items, emptyText) {
    var frag = document.createDocumentFragment();
    frag.appendChild(el('h2', null, title));
    if (hint) frag.appendChild(el('p', 'hint', hint));
    if (items && items.length) {
      var g = el('div', 'grid'); items.forEach(function (i) { g.appendChild(card(i)); }); frag.appendChild(g);
    } else frag.appendChild(el('div', 'empty', emptyText));
    return frag;
  }

  function render(d) {
    results.textContent = '';
    if (d.query) results.appendChild(el('p', 'q', 'Results for: ' + d.query));
    if (d.bestDeal) {
      var h = el('h2', null, 'Our pick for you'); h.style.textAlign = 'center'; results.appendChild(h);
      results.appendChild(card(d.bestDeal, { best: true }));
    }
    var cname = COUNTRIES[d.country] || d.country;
    if (!d.aliOnly) results.appendChild(section('Brands & stores in ' + cname, 'Local shops — usually faster delivery and easier returns.', d.local, 'No local stores with prices were found for this product.'));
    var emptyAli = d.aliexpressStatus === 'pending' ? 'AliExpress budget deals are coming soon.'
      : d.aliexpressStatus === 'google' ? 'No AliExpress products found. Try describing the product in a few words.'
      : d.aliexpressStatus === 'error' ? 'AliExpress is temporarily unavailable. Please try again later.'
      : 'No AliExpress products found for this search.';
    results.appendChild(section(d.aliOnly ? 'Top AliExpress picks' : 'Budget picks on AliExpress', 'Cheaper options with good ratings. Delivery from abroad usually takes longer.', d.budget, emptyAli));
    if (d.notes && d.notes.length) results.appendChild(el('p', 'notes', d.notes.join(' ')));
    results.hidden = false;
    results.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    showMsg(''); results.hidden = true;
    var text = desc.value.trim();
    if (!currentBlob && !text) { showMsg('Please upload a photo of the product or type a description.'); return; }
    try { localStorage.setItem('shopio_country', country.value); } catch (x) {}
    var fd = new FormData();
    if (currentBlob) fd.append('image', currentBlob, 'product.jpg');
    fd.append('description', text); fd.append('country', country.value);
    go.disabled = true; go.textContent = 'Searching…'; loading.hidden = false;

    var ctrl = new AbortController(); var t = setTimeout(function () { ctrl.abort(); }, 60000);
    fetch('/api/search', { method: 'POST', body: fd, signal: ctrl.signal })
      .then(function (r) { return r.json().catch(function () { return { error: 'Unexpected response from the server.' }; }); })
      .then(function (d) { if (d.error) showMsg(d.error); else render(d); })
      .catch(function (err) {
        showMsg(err && err.name === 'AbortError' ? 'The search took too long. Please try again.' : 'Network problem. Please check your connection and try again.');
      })
      .then(function () { clearTimeout(t); go.disabled = false; go.textContent = 'Search'; loading.hidden = true; });
  });
})();
