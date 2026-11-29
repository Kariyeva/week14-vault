const fs = require('node:fs');
const path = require('node:path');
const {program} = require('../src/config.json');
const idl = JSON.parse(fs.readFileSync(path.join(__dirname, '../../target/idl/simple_vault.json'), 'utf8'));
if (idl.address !== program) throw Error('IDL не совпадает с Devnet программой недели 13.');
for (const name of ['initialize_vault','create_user_card','deposit','withdraw']) {
  if (!idl.instructions.some(ix => ix.name === name)) throw Error('В IDL нет ' + name);
}
fs.writeFileSync(path.join(__dirname, '../src/idl.json'), JSON.stringify(idl, null, 2) + '\n');
