'use strict';
// The console sends an account's id as its name when the account has none.
const { openPage } = require('./fakePage');

const CUSTOMER = '3f9a1c72-5b0e-4d18-9c44-7a2be0d6f153';

function accountsLine(accounts) {
    const page = openPage({ host: async () => ({}) });
    page.show({ structuredContent: { view: 'setup', account: { summary: 'Ready.', accounts }, steps: [] } });
    const lines = page.app.all((n) => n.classList.contains('muted')).map((n) => n.textContent);
    return lines.filter((t) => t.startsWith('Accounts: '));
}

test('the setup page keeps an account\'s name and shortens the id of an account without one', () => {
    expect(accountsLine([
        { id: `${CUSTOMER}_cus1`, name: 'Primary Account' },
        { id: `${CUSTOMER}_cus2`, name: `${CUSTOMER}_cus2` },
        { id: `${CUSTOMER}_cus10`, name: null },
        { id: CUSTOMER, name: CUSTOMER },
        { id: 'a1', name: 'a1' },
    ])).toEqual(['Accounts: Primary Account, 3f9a1c72…cus2, 3f9a1c72…cus10, 3f9a1c72…f153, a1']);
});

test('an account with neither a name nor an id is left out', () => {
    expect(accountsLine([{ id: null, name: null }])).toEqual([]);
});
