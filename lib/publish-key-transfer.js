/**
 * publish-key-transfer.js - Carry a publish.js secret key from one browser to another.
 *
 * publish.js keeps one random secret key per browser, in localStorage. The server derives
 * the namespace where documents are stored from that key, so two browsers of the same
 * person write to two different namespaces. This add-on moves the key across:
 *
 *   - Export: a dialog with a link (and a QR code, when qr.js is loaded) that carries the
 *     key in the URL fragment. The fragment never reaches any server.
 *   - Import: opening that link asks for confirmation, stores the key in this browser and
 *     keeps the replaced key as a backup that can be restored from the same dialog.
 *
 * Usage (load this file BEFORE the app code that calls pub.bind()):
 *
 *   <script src="lib/qr.js"></script>                    <!-- optional: enables the QR -->
 *   <script src="lib/publish.js"></script>
 *   <script src="lib/publish-key-transfer.js"></script>
 *
 *   const pub = new Publish({ storageKey: 'my-app-key' });
 *   const keys = PublishKeyTransfer.attach(pub, { accent: '#8b7355' });
 *   button.onclick = () => keys.open();
 *
 * attach() options:
 *   lang      'es' | 'en'. Default: taken from navigator.language.
 *   accent    CSS color for the primary buttons. Default '#2f6fed'.
 *   baseUrl   URL the exported link points to. Default: this page, without query or hash.
 *   onChange  function(newKey) called after the key of this browser changes.
 *
 * The object returned by attach() also exposes exportUrl(), importKey(key),
 * restorePrevious(), previousKeys() and namespace(key).
 */
(function (root) {
    'use strict';

    var KEY_PATTERN = '[A-Za-z0-9_-]{16,128}';
    var HASH_RE = new RegExp('^#publish-key=(' + KEY_PATTERN + ')$');
    var LINK_RE = new RegExp('#publish-key=(' + KEY_PATTERN + ')$');
    var BARE_RE = new RegExp('^' + KEY_PATTERN + '$');
    var MAX_BACKUPS = 5;

    // The key is taken out of the address bar as soon as this file loads, before the app
    // gets to read location.hash: publish.js would try to load it as a document id, and
    // a key left in the URL ends up in the history and in whatever the user shares next.
    var pendingKey = null;
    try {
        var found = HASH_RE.exec(root.location.hash);
        if (found) {
            pendingKey = found[1];
            root.history.replaceState(null, '', root.location.pathname + root.location.search);
        }
    } catch (e) { /* no location or history: nothing to import */ }

    var TEXTS = {
        es: {
            exportTitle: 'Usar esta llave en otro dispositivo',
            exportIntro: 'Cada navegador guarda con su propia llave. Abre este enlace en el otro dispositivo y pasará a guardar en el mismo espacio que este.',
            space: 'Espacio de este navegador',
            scan: 'Escanea el código con la cámara del otro dispositivo, o envíate el enlace.',
            copy: 'Copiar enlace',
            copied: 'Copiado',
            share: 'Compartir',
            warning: 'Quien tenga este enlace puede modificar lo que guardaste desde aquí. Envíalo por un canal tuyo y no lo publiques.',
            bringTitle: 'Traer una llave a este navegador',
            bringPlaceholder: 'Pega aquí el enlace o la llave',
            bringButton: 'Usar',
            bringInvalid: 'Ese texto no contiene una llave válida.',
            restore: 'Volver a la llave anterior',
            restoreHint: 'espacio',
            close: 'Cerrar',
            importTitle: '¿Usar la llave que trae este enlace?',
            importBody: 'Este navegador pasará a guardar en el espacio {new}, el mismo del dispositivo que generó el enlace.',
            importOld: 'Lo que guardaste antes desde aquí (espacio {old}) se seguirá pudiendo leer. Para editarlo hará falta la llave anterior, que queda guardada como respaldo en este navegador.',
            importCaution: 'Acepta solo si el enlace lo generaste tú.',
            importAccept: 'Usar esta llave',
            importCancel: 'Cancelar',
            doneImported: 'Listo: este navegador ya guarda en el espacio {new}.',
            doneSame: 'Este navegador ya usaba esa llave (espacio {new}).',
            doneRestored: 'Llave anterior restaurada: espacio {new}.',
            noStorage: 'Este navegador no permite guardar la llave (almacenamiento bloqueado).'
        },
        en: {
            exportTitle: 'Use this key on another device',
            exportIntro: 'Each browser saves with its own key. Open this link on the other device and it will save to the same space as this one.',
            space: 'Space of this browser',
            scan: 'Scan the code with the camera of the other device, or send yourself the link.',
            copy: 'Copy link',
            copied: 'Copied',
            share: 'Share',
            warning: 'Anyone holding this link can modify what you saved from here. Send it through a channel of your own and do not publish it.',
            bringTitle: 'Bring a key into this browser',
            bringPlaceholder: 'Paste the link or the key here',
            bringButton: 'Use',
            bringInvalid: 'That text does not contain a valid key.',
            restore: 'Go back to the previous key',
            restoreHint: 'space',
            close: 'Close',
            importTitle: 'Use the key carried by this link?',
            importBody: 'This browser will save to the space {new}, the same one as the device that generated the link.',
            importOld: 'What you saved before from here (space {old}) can still be read. Editing it will require the previous key, which is kept as a backup in this browser.',
            importCaution: 'Accept only if you generated the link yourself.',
            importAccept: 'Use this key',
            importCancel: 'Cancel',
            doneImported: 'Done: this browser now saves to the space {new}.',
            doneSame: 'This browser was already using that key (space {new}).',
            doneRestored: 'Previous key restored: space {new}.',
            noStorage: 'This browser does not allow storing the key (storage is blocked).'
        }
    };

    var CSS = [
        ':host { all: initial; }',
        '* { box-sizing: border-box; }',
        '.backdrop { position: fixed; inset: 0; z-index: 2147483000; display: flex; align-items: center;',
        '  justify-content: center; padding: 16px; background: rgba(20, 18, 15, 0.55);',
        '  -webkit-backdrop-filter: blur(3px); backdrop-filter: blur(3px); animation: fade 0.18s ease; }',
        '.card { --accent: #2f6fed; --bg: #ffffff; --fg: #26231f; --muted: #6b655d; --line: #e4ded5;',
        '  --soft: #f6f2ec; --warn-bg: #fff6e0; --warn-fg: #6b4a00; --warn-line: #f0d48a;',
        '  width: 100%; max-width: 420px; max-height: calc(100vh - 32px); overflow-y: auto;',
        '  background: var(--bg); color: var(--fg); border-radius: 16px; padding: 22px 22px 18px;',
        '  font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;',
        '  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35); animation: rise 0.22s cubic-bezier(.2,.8,.3,1);',
        '  scrollbar-width: thin; scrollbar-color: var(--line) transparent; }',
        '.card::-webkit-scrollbar { width: 8px; }',
        '.card::-webkit-scrollbar-thumb { background: var(--line); border-radius: 8px; }',
        '@media (prefers-color-scheme: dark) {',
        '  .card { --bg: #1f1d1a; --fg: #ece7df; --muted: #a39b90; --line: #3a362f; --soft: #2a2723;',
        '    --warn-bg: #3a2f12; --warn-fg: #f3d68a; --warn-line: #6b5518; } }',
        'h2 { margin: 0 0 8px; font-size: 18px; line-height: 1.3; font-weight: 650; }',
        'p { margin: 0 0 12px; }',
        '.muted { color: var(--muted); font-size: 13.5px; }',
        '.space { display: flex; align-items: center; justify-content: space-between; gap: 12px;',
        '  background: var(--soft); border-radius: 10px; padding: 8px 12px; margin-bottom: 14px; font-size: 13.5px; }',
        'code { font: 600 14px/1 ui-monospace, "SF Mono", Menlo, Consolas, monospace; letter-spacing: 0.04em; }',
        '.qr { display: flex; justify-content: center; margin: 4px 0 10px; }',
        '.qr > div { background: #fff; padding: 10px; border-radius: 12px; border: 1px solid var(--line); line-height: 0; }',
        '.qr svg { width: 208px; height: 208px; display: block; }',
        '.link { width: 100%; border: 1px solid var(--line); background: var(--soft); color: var(--fg);',
        '  border-radius: 10px; padding: 9px 11px; font: 12.5px ui-monospace, Menlo, Consolas, monospace; margin-bottom: 10px; }',
        '.row { display: flex; gap: 8px; flex-wrap: wrap; }',
        'button { font: inherit; font-weight: 600; border-radius: 10px; padding: 10px 14px; cursor: pointer;',
        '  border: 1px solid var(--line); background: transparent; color: var(--fg); transition: filter .15s, background .15s; }',
        'button:hover { background: var(--soft); }',
        'button.primary { background: var(--accent); border-color: var(--accent); color: #fff; flex: 1 1 auto; }',
        'button.primary:hover { filter: brightness(0.92); background: var(--accent); }',
        'button.grow { flex: 1 1 auto; }',
        'button:focus-visible, input:focus-visible, summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }',
        '.warn { background: var(--warn-bg); color: var(--warn-fg); border: 1px solid var(--warn-line);',
        '  border-radius: 10px; padding: 9px 12px; font-size: 13px; margin: 14px 0 12px; }',
        'details { border-top: 1px solid var(--line); padding-top: 10px; margin-top: 4px; }',
        'summary { cursor: pointer; font-weight: 600; font-size: 14px; padding: 2px 0; }',
        'details .row { margin-top: 10px; }',
        'details input { flex: 1 1 160px; min-width: 0; border: 1px solid var(--line); background: var(--bg);',
        '  color: var(--fg); border-radius: 10px; padding: 9px 11px; font: inherit; font-size: 14px; }',
        '.error { color: #c0392b; font-size: 13px; margin: 8px 0 0; min-height: 1em; }',
        '.restore { margin-top: 10px; width: 100%; font-weight: 500; font-size: 14px; }',
        '.foot { display: flex; justify-content: flex-end; margin-top: 14px; }',
        '.toast { position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%); z-index: 2147483001;',
        '  max-width: calc(100vw - 32px); background: #26231f; color: #fff; padding: 11px 16px; border-radius: 12px;',
        '  font: 14px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;',
        '  box-shadow: 0 10px 30px rgba(0,0,0,.3); animation: rise 0.22s ease; }',
        '.toast code { color: #ffd98a; }',
        '@keyframes fade { from { opacity: 0; } to { opacity: 1; } }',
        '@keyframes rise { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }',
        '.toast { animation-name: toastin; }',
        '@keyframes toastin { from { opacity: 0; transform: translate(-50%, 10px); } to { opacity: 1; transform: translate(-50%, 0); } }',
        '@media (prefers-reduced-motion: reduce) { .backdrop, .card, .toast { animation: none; } }'
    ].join('\n');

    function escapeHtml(text) {
        return String(text).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    /** Extract a key from a pasted link or from a bare key. Returns null when there is none. */
    function parseKey(text) {
        text = String(text || '').trim();
        var m = LINK_RE.exec(text);
        if (m) return m[1];
        return BARE_RE.test(text) ? text : null;
    }

    /** Namespace the server derives from a key: first 8 hex chars of its SHA-256. */
    function namespaceOf(key) {
        if (!key || !root.crypto || !root.crypto.subtle || !root.TextEncoder) {
            return Promise.resolve('········');
        }
        return root.crypto.subtle.digest('SHA-256', new root.TextEncoder().encode(key)).then(function (buf) {
            var bytes = new Uint8Array(buf);
            var hex = '';
            for (var i = 0; i < 4; i++) hex += bytes[i].toString(16).padStart(2, '0');
            return hex;
        }).catch(function () { return '········'; });
    }

    function Transfer(pub, options) {
        options = options || {};
        this.pub = pub;
        this.storageKey = pub.storageKey;
        this.backupKey = pub.storageKey + ':previous';
        var lang = options.lang || (root.navigator && root.navigator.language) || 'en';
        this.t = TEXTS[String(lang).slice(0, 2).toLowerCase()] || TEXTS.en;
        this.accent = options.accent || '#2f6fed';
        this.baseUrl = options.baseUrl || (root.location.origin + root.location.pathname);
        this.onChange = options.onChange || function () {};
        this.host = null;
        this.shadow = null;
        this.lastFocus = null;
        this._onKeydown = this._onKeydown.bind(this);
    }

    /** Key currently stored in this browser, without generating one. */
    Transfer.prototype.currentKey = function () {
        try { return root.localStorage.getItem(this.storageKey); } catch (e) { return null; }
    };

    /** Link that carries the key of this browser. Generates the key if there was none. */
    Transfer.prototype.exportUrl = function () {
        return this.baseUrl + '#publish-key=' + this.pub.getSecretKey();
    };

    Transfer.prototype.namespace = function (key) {
        return namespaceOf(key === undefined ? this.currentKey() : key);
    };

    /** Keys this browser used before, newest first: [{ key, replacedAt }]. */
    Transfer.prototype.previousKeys = function () {
        try {
            var list = JSON.parse(root.localStorage.getItem(this.backupKey) || '[]');
            return Array.isArray(list) ? list : [];
        } catch (e) { return []; }
    };

    /**
     * Make `key` the key of this browser. The replaced key goes to the backup list.
     * Returns 'imported', 'same' or 'invalid'. Throws when localStorage is not writable.
     */
    Transfer.prototype.importKey = function (key) {
        key = parseKey(key);
        if (!key) return 'invalid';
        var current = this.currentKey();
        if (current === key) return 'same';
        var backups = this.previousKeys().filter(function (b) { return b.key !== key && b.key !== current; });
        if (current) backups.unshift({ key: current, replacedAt: new Date().toISOString() });
        root.localStorage.setItem(this.backupKey, JSON.stringify(backups.slice(0, MAX_BACKUPS)));
        root.localStorage.setItem(this.storageKey, key);
        this.onChange(key);
        return 'imported';
    };

    /** Swap back to the most recent backup. Returns false when there is none. */
    Transfer.prototype.restorePrevious = function () {
        var backups = this.previousKeys();
        if (!backups.length) return false;
        return this.importKey(backups[0].key) === 'imported';
    };

    // --- Dialogs -----------------------------------------------------------------------

    Transfer.prototype._mount = function (html) {
        this.close();
        this.lastFocus = root.document.activeElement;
        this.host = root.document.createElement('div');
        this.host.setAttribute('data-publish-key-transfer', '');
        this.shadow = this.host.attachShadow({ mode: 'open' });
        this.shadow.innerHTML = '<style>' + CSS + '</style>' +
            '<div class="backdrop"><div class="card" role="dialog" aria-modal="true" aria-labelledby="pkt-title" ' +
            'style="--accent:' + escapeHtml(this.accent) + '">' + html + '</div></div>';
        root.document.body.appendChild(this.host);
        var self = this;
        this.shadow.querySelector('.backdrop').addEventListener('mousedown', function (e) {
            if (e.target === e.currentTarget) self.close();
        });
        root.document.addEventListener('keydown', this._onKeydown, true);
        return this.shadow;
    };

    Transfer.prototype._onKeydown = function (e) {
        if (!this.shadow) return;
        if (e.key === 'Escape') {
            e.stopPropagation();
            this.close();
            return;
        }
        if (e.key !== 'Tab') return;
        // Keep the focus inside the dialog.
        var items = this.shadow.querySelectorAll('button, input, summary');
        if (!items.length) return;
        var first = items[0], last = items[items.length - 1];
        var active = this.shadow.activeElement;
        if (e.shiftKey && (active === first || !active)) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && (active === last || !active)) { e.preventDefault(); first.focus(); }
    };

    Transfer.prototype.close = function () {
        if (!this.host) return;
        root.document.removeEventListener('keydown', this._onKeydown, true);
        this.host.remove();
        this.host = null;
        this.shadow = null;
        if (this.lastFocus && this.lastFocus.focus) {
            try { this.lastFocus.focus(); } catch (e) { /* element is gone */ }
        }
    };

    Transfer.prototype.toast = function (template, ns) {
        var host = root.document.createElement('div');
        var shadow = host.attachShadow({ mode: 'open' });
        var html = escapeHtml(template).replace('{new}', '<code>' + escapeHtml(ns) + '</code>');
        shadow.innerHTML = '<style>' + CSS + '</style><div class="toast" role="status">' + html + '</div>';
        root.document.body.appendChild(host);
        root.setTimeout(function () { host.remove(); }, 5000);
    };

    Transfer.prototype._announce = function (result, restored) {
        var self = this;
        return this.namespace().then(function (ns) {
            var text = result === 'same' ? self.t.doneSame : (restored ? self.t.doneRestored : self.t.doneImported);
            self.toast(text, ns);
        });
    };

    /** Store the key and tell the user what happened. Storage failures become a toast. */
    Transfer.prototype._apply = function (key, restored) {
        var result;
        try {
            result = this.importKey(key);
        } catch (e) {
            this.close();
            this.toast(this.t.noStorage, '');
            return Promise.resolve('error');
        }
        if (result === 'invalid') return Promise.resolve(result);
        this.close();
        return this._announce(result, restored).then(function () { return result; });
    };

    /** Open the export dialog. */
    Transfer.prototype.open = function () {
        var self = this, t = this.t;
        var url;
        try {
            url = this.exportUrl();
        } catch (e) {
            this.toast(t.noStorage, '');
            return Promise.resolve();
        }
        var backups = this.previousKeys();
        var qr = '';
        if (typeof root.encodeQR === 'function') {
            try { qr = '<div class="qr"><div>' + root.encodeQR(url, 'svg', { ecc: 'medium', border: 1 }) + '</div></div>'; }
            catch (e) { qr = ''; }
        }
        var canShare = !!(root.navigator && root.navigator.share);
        return Promise.all([
            this.namespace(),
            backups.length ? namespaceOf(backups[0].key) : Promise.resolve(null)
        ]).then(function (spaces) {
            var shadow = self._mount(
                '<h2 id="pkt-title">' + escapeHtml(t.exportTitle) + '</h2>' +
                '<p class="muted">' + escapeHtml(t.exportIntro) + '</p>' +
                '<div class="space"><span>' + escapeHtml(t.space) + '</span><code>' + escapeHtml(spaces[0]) + '</code></div>' +
                qr +
                (qr ? '<p class="muted">' + escapeHtml(t.scan) + '</p>' : '') +
                '<input class="link" readonly aria-label="' + escapeHtml(t.copy) + '" value="' + escapeHtml(url) + '">' +
                '<div class="row">' +
                '<button class="primary" data-act="copy">' + escapeHtml(t.copy) + '</button>' +
                (canShare ? '<button class="grow" data-act="share">' + escapeHtml(t.share) + '</button>' : '') +
                '</div>' +
                '<div class="warn">' + escapeHtml(t.warning) + '</div>' +
                '<details><summary>' + escapeHtml(t.bringTitle) + '</summary>' +
                '<div class="row"><input data-role="paste" autocomplete="off" spellcheck="false" placeholder="' +
                escapeHtml(t.bringPlaceholder) + '"><button data-act="bring">' + escapeHtml(t.bringButton) + '</button></div>' +
                '<p class="error" data-role="error" aria-live="polite"></p>' +
                (spaces[1] ? '<button class="restore" data-act="restore">' + escapeHtml(t.restore) +
                    ' (' + escapeHtml(t.restoreHint) + ' <code>' + escapeHtml(spaces[1]) + '</code>)</button>' : '') +
                '</details>' +
                '<div class="foot"><button data-act="close">' + escapeHtml(t.close) + '</button></div>'
            );
            var link = shadow.querySelector('.link');
            var copyBtn = shadow.querySelector('[data-act="copy"]');
            link.addEventListener('focus', function () { link.select(); });
            copyBtn.addEventListener('click', function () {
                var done = function () {
                    copyBtn.textContent = t.copied;
                    root.setTimeout(function () { if (copyBtn.isConnected) copyBtn.textContent = t.copy; }, 1600);
                };
                var fallback = function () {
                    link.select();
                    try { root.document.execCommand('copy'); done(); } catch (e) { /* link stays selected */ }
                };
                if (root.navigator.clipboard && root.navigator.clipboard.writeText) {
                    root.navigator.clipboard.writeText(url).then(done, fallback);
                } else {
                    fallback();
                }
            });
            var shareBtn = shadow.querySelector('[data-act="share"]');
            if (shareBtn) shareBtn.addEventListener('click', function () {
                root.navigator.share({ url: url }).catch(function () { /* cancelled */ });
            });
            var paste = shadow.querySelector('[data-role="paste"]');
            var error = shadow.querySelector('[data-role="error"]');
            var bring = function () {
                var key = parseKey(paste.value);
                if (!key) { error.textContent = t.bringInvalid; return; }
                self.confirmImport(key);
            };
            shadow.querySelector('[data-act="bring"]').addEventListener('click', bring);
            paste.addEventListener('keydown', function (e) { if (e.key === 'Enter') bring(); });
            paste.addEventListener('input', function () { error.textContent = ''; });
            var restoreBtn = shadow.querySelector('[data-act="restore"]');
            if (restoreBtn) restoreBtn.addEventListener('click', function () { self._apply(backups[0].key, true); });
            shadow.querySelector('[data-act="close"]').addEventListener('click', function () { self.close(); });
            copyBtn.focus();
        });
    };

    /** Ask before replacing the key of this browser with `key`. */
    Transfer.prototype.confirmImport = function (key) {
        var self = this, t = this.t;
        key = parseKey(key);
        if (!key) return Promise.resolve('invalid');
        var current = this.currentKey();
        if (current === key) return this._apply(key, false);
        return Promise.all([namespaceOf(key), current ? namespaceOf(current) : Promise.resolve(null)]).then(function (spaces) {
            var mark = function (template, name, ns) {
                return escapeHtml(template).replace('{' + name + '}', '<code>' + escapeHtml(ns) + '</code>');
            };
            return new Promise(function (resolve) {
                var shadow = self._mount(
                    '<h2 id="pkt-title">' + escapeHtml(t.importTitle) + '</h2>' +
                    '<p>' + mark(t.importBody, 'new', spaces[0]) + '</p>' +
                    (spaces[1] ? '<p class="muted">' + mark(t.importOld, 'old', spaces[1]) + '</p>' : '') +
                    '<div class="warn">' + escapeHtml(t.importCaution) + '</div>' +
                    '<div class="row">' +
                    '<button class="primary" data-act="accept">' + escapeHtml(t.importAccept) + '</button>' +
                    '<button data-act="cancel">' + escapeHtml(t.importCancel) + '</button>' +
                    '</div>'
                );
                shadow.querySelector('[data-act="accept"]').addEventListener('click', function () {
                    resolve(self._apply(key, false));
                });
                var cancel = shadow.querySelector('[data-act="cancel"]');
                cancel.addEventListener('click', function () { self.close(); resolve('cancelled'); });
                // The safe choice gets the focus: Enter on a link someone else sent cancels.
                cancel.focus();
            });
        });
    };

    var PublishKeyTransfer = {
        /**
         * Wire the transfer to a Publish instance. If the page was opened through an
         * exported link, the confirmation dialog shows up as soon as the DOM is ready.
         */
        attach: function (pub, options) {
            var transfer = new Transfer(pub, options);
            if (pendingKey) {
                var key = pendingKey;
                pendingKey = null;
                var show = function () { transfer.confirmImport(key); };
                if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', show);
                else show();
            }
            return transfer;
        },
        parseKey: parseKey,
        namespaceOf: namespaceOf
    };

    root.PublishKeyTransfer = PublishKeyTransfer;
})(window);
