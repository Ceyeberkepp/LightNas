import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';

// A fixture for receipt lookup only. Context comes from an authenticated grant
// resolver in production, never JSON supplied alongside a replacement request.
function receiptState(db, context, {requestId,share,file}) {
  if (!context || context.share!==share || context.file!==file) return 'not-authorized';
  const grant=db.prepare('SELECT active FROM grants WHERE actor=? AND share=? AND file=? AND epoch=?')
    .get(context.actor,share,file,context.epoch);
  if (grant?.active!==1) return 'not-authorized';
  const receipt=db.prepare('SELECT 1 FROM receipts WHERE actor=? AND epoch=? AND share=? AND file=? AND id=?')
    .get(context.actor,context.epoch,share,file,requestId);
  return receipt ? 'previously-committed' : 'unknown';
}

test('receipt lookup cannot cross paths, shares, actors, or revoked grant epochs',()=>{
  const db=new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE grants(actor TEXT, share TEXT, file TEXT, epoch INTEGER, active INTEGER); CREATE TABLE receipts(actor TEXT, epoch INTEGER, share TEXT, file TEXT, id TEXT)');
    const grant=db.prepare('INSERT INTO grants VALUES(?,?,?,?,1)');
    for (const row of [['owner','a','note',1],['owner','b','note',1],['owner','a','other',1],['peer','a','note',1]]) grant.run(...row);
    db.prepare('INSERT INTO receipts VALUES(?,?,?,?,?)').run('owner',1,'a','note','receipt-1');
    const owner={actor:'owner',share:'a',file:'note',epoch:1};
    const lookup={requestId:'receipt-1',share:'a',file:'note'};
    assert.equal(receiptState(db,owner,lookup),'previously-committed');
    assert.equal(receiptState(db,null,lookup),'not-authorized');
    assert.equal(receiptState(db,owner,{...lookup,share:'b'}),'not-authorized');
    assert.equal(receiptState(db,owner,{...lookup,file:'other'}),'not-authorized');
    assert.equal(receiptState(db,{...owner,actor:'peer'},lookup),'unknown');
    assert.equal(receiptState(db,{...owner,share:'b'},{...lookup,share:'b'}),'unknown');
    assert.equal(receiptState(db,{...owner,file:'other'},{...lookup,file:'other'}),'unknown');
    db.exec("UPDATE grants SET active=0 WHERE actor='owner' AND share='a' AND file='note'");
    assert.equal(receiptState(db,owner,lookup),'not-authorized');
    grant.run('owner','a','note',2);
    assert.equal(receiptState(db,{...owner,epoch:2},lookup),'unknown');
    assert.equal(receiptState(db,owner,lookup),'not-authorized');
  } finally {db.close();}
});
