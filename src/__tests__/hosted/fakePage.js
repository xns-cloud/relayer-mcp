'use strict';
// Runs the real page script on a small stand-in DOM, with a host that answers what the test says.
const fs = require('fs');
const path = require('path');

const HTML = fs.readFileSync(path.join(__dirname, '..', '..', 'hosted', 'ui', 'concierge.html'), 'utf8');

class Node {
    constructor(tag, text) { this.tag = tag; this.own = text || ''; this.kids = []; this.attrs = {}; this.parent = null; this.handlers = {}; this.style = {}; this.hidden = false; this.disabled = false; }
    get textContent() { return this.own + this.kids.map((k) => k.textContent).join(''); }
    set textContent(v) { this.kids = []; this.own = String(v); }
    get firstChild() { return this.kids[0] || null; }
    get nextElementSibling() { return this.parent ? this.parent.kids[this.parent.kids.indexOf(this) + 1] || null : null; }
    get classList() { return { contains: (c) => (this.attrs.class || '').split(' ').includes(c) }; }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'hidden') this.hidden = true; }
    addEventListener(k, fn) { this.handlers[k] = fn; }
    remove() { if (this.parent) { this.parent.kids.splice(this.parent.kids.indexOf(this), 1); this.parent = null; } }
    insertAt(node, i) { node.remove(); node.parent = this; this.kids.splice(i, 0, node); return node; }
    appendChild(node) { return this.insertAt(node, this.kids.length); }
    insertBefore(node, ref) { return this.insertAt(node, ref ? this.kids.indexOf(ref) : this.kids.length); }
    insertAdjacentElement(_where, node) { return this.parent.insertAt(node, this.parent.kids.indexOf(this) + 1); }
    replaceChildren(...nodes) { this.kids.forEach((k) => { k.parent = null; }); this.kids = []; this.own = ''; nodes.forEach((n) => this.appendChild(n)); }
    scrollIntoView() {}
    getBoundingClientRect() { return { height: 100 }; }
    all(test) { return this.kids.flatMap((k) => [...(test(k) ? [k] : []), ...k.all(test)]); }
    click() { if (!this.disabled) this.handlers.click(); }
}

const settle = () => new Promise((resolve) => { setTimeout(resolve, 20); });

/** host(method, params) returns the result, or a promise of it. */
function openPage({ host, html = HTML, navigator = {}, execCommand = () => false }) {
    const body = new Node('body'); const app = new Node('main'); app.attrs.id = 'app'; body.appendChild(app);
    const root = new Node('html'); root.appendChild(body);
    let listener;
    const parent = { postMessage(msg) {
        if (msg.id === undefined) return;
        Promise.resolve().then(() => host(msg.method, msg.params)).then(
            (result) => listener({ source: parent, data: { jsonrpc: '2.0', id: msg.id, result } }),
            (err) => listener({ source: parent, data: { jsonrpc: '2.0', id: msg.id, error: { message: err.message } } }));
    } };
    const window = { parent, addEventListener: (_k, fn) => { listener = fn; }, getSelection: () => ({ selectAllChildren() {} }) };
    const document = {
        body, documentElement: root, execCommand,
        createElement: (tag) => new Node(tag), createTextNode: (text) => new Node('#text', text),
        getElementById: (id) => root.all((n) => n.attrs.id === id)[0] || null,
        contains: (node) => root.all((n) => n === node).length > 0,
    };
    const script = /<script>([\s\S]*)<\/script>/.exec(html)[1];
    new Function('window', 'document', 'navigator', script)(window, document, navigator); // eslint-disable-line no-new-func
    return {
        app, settle,
        show: (result) => listener({ source: parent, data: { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: result } }),
        buttons: (label) => app.all((n) => n.tag === 'button' && n.textContent === label),
        byId: document.getElementById,
    };
}

module.exports = { openPage, settle, HTML };
