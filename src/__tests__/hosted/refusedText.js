'use strict';
// Reads the rule in refused-text.json: what no text the connector serves may hold. hits() gives
// every place in a value that breaks it.

const rules = require('./refused-text.json');

const { find, connector } = rules.addresses;
const START_PAGE = new RegExp(connector.startPage.pattern, connector.startPage.flags);
const OWN_HOSTS = rules.exceptions.ownMachineHosts.map((entry) => entry.split(' and any name under it'))
    .map(([name, under]) => (host) => host === name || (under === '' && host.endsWith(`.${name}`)));

const isOwnHost = (host) => OWN_HOSTS.some((matches) => matches(host));
const ALLOWED = {
    url: (match) => (match.startsWith(connector.linkPrefix) && (!match.startsWith(`${connector.linkPrefix}start`) || START_PAGE.test(match)))
        || (URL.canParse(match) && isOwnHost(new URL(match).hostname)),
    bareHost: (match) => match === 'xns.tech' || isOwnHost(match),
    email: (match) => match === 'support@xns.tech',
};

function commandHits(text, commands = rules.commands) {
    return commands.flatMap((rule) => {
        const match = text.match(new RegExp(rule.pattern, rule.flags));
        return match ? [`${rule.id}: ${match[0]}`] : [];
    });
}

function addressHits(text) {
    return Object.keys(ALLOWED).flatMap((kind) => [...text.matchAll(new RegExp(find[kind].pattern, find[kind].flags))]
        .map(([match]) => match.replace(/[.,;:]$/, ''))
        .filter((match) => !ALLOWED[kind](match))
        .map((match) => `${kind}: ${match}`));
}

const isProtocolKey = (at) => rules.exceptions.protocolKeys.some((key) => at === key || at.endsWith(`.${key}`));

/** Every text in a value with the place it stands at, names of fields included. A text that is JSON is opened. */
function texts(value, at) {
    if (typeof value === 'string') {
        try {
            const inner = JSON.parse(value);
            if (inner !== null && typeof inner === 'object') return texts(inner, at);
        } catch {
            // Plain text.
        }
        return [[at, value]];
    }
    if (value === null || typeof value !== 'object') return [];
    return Object.entries(value).flatMap(([key, inner]) => {
        const place = `${at}.${key}`;
        return isProtocolKey(place) ? [] : [[place, key], ...texts(inner, place)];
    });
}

const hits = (served) => texts(served, '').flatMap(([at, text]) => [...commandHits(text), ...addressHits(text)].map((hit) => `${at.slice(1)} ${hit}`));

module.exports = { rules, commandHits, addressHits, hits };
