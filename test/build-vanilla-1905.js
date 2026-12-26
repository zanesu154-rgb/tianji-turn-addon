// 用已取得的 Bedrock 1.9.0.5 原版 en_US.lang 复核或重建指纹，不下载或输出游戏文本。
// https://github.com/YozakuraStudios/MCBVanillaResourcePack/blob/ea00b8272edba541e7d041663f8e4bc24c262741/bedrock/texts/en_US.lang
// node test/build-vanilla-1905.js path/to/en_US.lang [--write]
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

function signature(key, value) {
    return crypto.createHash('sha256').update(JSON.stringify([key, value])).digest().subarray(0, 12).toString('base64');
}
function build(NS, english) {
    const rows = [], numbered = [];
    for (const [key, value] of english) {
        rows.push(signature(key, value));
        const fixed = NS.fixMixedPlaceholders(value);
        if (fixed != null && fixed !== value) numbered.push(signature(key, fixed));
    }
    assert.equal(new Set(rows).size, english.size);
    return { rows: rows.sort().join(''), numbered: numbered.sort() };
}

module.exports = { signature, build };

if (require.main === module) {
    const { NS } = require('./load');
    const bytes = fs.readFileSync(process.argv[2]);
    assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),
        '211ab52b9545d207576a7d1210e1dde2f9dc3bb8b1f92f07735ccdbb0c5806c9');
    const ref = build(NS, NS.parseLang(bytes.toString('utf8')));
    assert.equal(ref.rows.length, 6765 * 16);
    assert.equal(ref.numbered.length, 1);
    if (process.argv[3] === '--write') {
        const file = path.join(__dirname, '../src/lang-blacklist.js');
        const start = '    // Bedrock 1.9.0.5 · test/build-vanilla-1905.js';
        const end = '    // end Bedrock 1.9.0.5';
        const source = fs.readFileSync(file, 'utf8');
        const a = source.indexOf(start), b = source.indexOf(end, a);
        assert.ok(a >= 0 && b > a);
        const parts = ref.rows.match(/.{1,128}/g);
        const data = start + '\n    NS.vanillaEnglish1905 = {\n        rows: \'' +
            parts.join('\' +\n              \'') + '\',\n        numbered: ' + JSON.stringify(ref.numbered) + ',\n    };\n';
        fs.writeFileSync(file, source.slice(0, a) + data + source.slice(b));
    } else {
        assert.deepEqual(NS.vanillaEnglish1905, ref);
        console.log('Bedrock 1.9.0.5 en_US: 6765 pairs verified');
    }
}
