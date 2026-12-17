'use strict';

const { shapeAccount } = require('../../hosted/tools/accountShape');

describe('shapeAccount plan kind', () => {
    test.each([
        ['six', 'six'],
        ['twelve', 'twelve'],
        ['free', 'free'],
        ['other', 'other'],
        ['premium', null],
        [undefined, null],
    ])('the console kind %p is passed on as %p', (kind, expected) => {
        const shaped = shapeAccount({ id: 'a1', plan: { id: 'D2-100GB-F', kind, usdPerTb: null } });
        expect(shaped.plan).toEqual({ id: 'D2-100GB-F', kind: expected, usdPerTb: null });
    });
});
