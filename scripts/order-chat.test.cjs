const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');

function loadChat() {
  const source = stripTypeScriptTypes(fs.readFileSync('src/lib/logistics/order-chat.ts', 'utf8'), { mode: 'strip' })
    .replace(/^import .*$/gm, '')
    .replace(/export (class|function|const)/g, '$1')
    .replace(/\bpublic /g, '')
    + '\nexports.buildMessage = buildMessage; exports.messagesForOrder = messagesForOrder;'
    + '\nexports.trimMessages = trimMessages; exports.unreadCount = unreadCount;'
    + '\nexports.markRead = markRead; exports.normalizeMessageText = normalizeMessageText;'
    + '\nexports.MAX_MESSAGE_LENGTH = MAX_MESSAGE_LENGTH; exports.MAX_MESSAGES_PER_ORDER = MAX_MESSAGES_PER_ORDER;';

  const context = { exports: {}, require: () => require('node:crypto'), console, crypto: require('node:crypto') };
  vm.runInNewContext(source, context);
  return context.exports;
}

const chat = loadChat();
const STORE = 'store_bella_pizza';

test('mensagem da loja nasce não lida pelo entregador', () => {
  const message = chat.buildMessage({ storeId: STORE, orderId: 'o1', author: 'loja', authorName: 'Bella Pizza', text: '  Saiu para entrega?  ' });
  assert.equal(message.text, 'Saiu para entrega?');
  assert.equal(message.author, 'loja');
  assert.equal(message.readByDriverAt, null);
  assert.ok(message.readByStoreAt, 'quem escreve já leu');
  assert.match(message.id, /^msg_[0-9a-f-]{36}$/);
});

test('texto vazio, só espaços ou inválido é recusado', () => {
  for (const text of ['', '   ', '\n\t', null, undefined, 123]) {
    assert.throws(() => chat.normalizeMessageText(text), /Escreva uma mensagem/);
  }
});

test('mensagem longa demais é recusada e o limite é 500', () => {
  assert.equal(chat.normalizeMessageText('a'.repeat(500)).length, 500);
  assert.throws(() => chat.normalizeMessageText('a'.repeat(501)), /muito longa/);
});

test('caracteres de controle são removidos (sem quebrar o chat)', () => {
  assert.equal(chat.normalizeMessageText('Oi\u0000\u0007 tudo bem'), 'Oi tudo bem');
});

test('histórico é isolado por loja e por pedido', () => {
  const messages = [
    chat.buildMessage({ storeId: STORE, orderId: 'o1', author: 'loja', text: 'pedido 1' }),
    chat.buildMessage({ storeId: STORE, orderId: 'o2', author: 'loja', text: 'pedido 2' }),
    chat.buildMessage({ storeId: 'outra_loja', orderId: 'o1', author: 'loja', text: 'outra loja' }),
  ];
  const list = chat.messagesForOrder(messages, STORE, 'o1');
  assert.equal(list.length, 1);
  assert.equal(list[0].text, 'pedido 1');
});

test('contagem de não lidas muda por lado', () => {
  const messages = [
    chat.buildMessage({ storeId: STORE, orderId: 'o1', author: 'loja', text: 'loja falou' }),
    chat.buildMessage({ storeId: STORE, orderId: 'o1', author: 'entregador', text: 'entregador falou' }),
  ];
  assert.equal(chat.unreadCount(messages, STORE, 'o1', 'loja'), 1);
  assert.equal(chat.unreadCount(messages, STORE, 'o1', 'entregador'), 1);
  assert.equal(chat.markRead(messages, STORE, 'o1', 'entregador'), true);
  assert.equal(chat.unreadCount(messages, STORE, 'o1', 'entregador'), 0);
  assert.equal(chat.unreadCount(messages, STORE, 'o1', 'loja'), 1, 'ler não afeta o outro lado');
});

test('marcar como lido duas vezes não muda nada', () => {
  const messages = [chat.buildMessage({ storeId: STORE, orderId: 'o1', author: 'loja', text: 'oi' })];
  assert.equal(chat.markRead(messages, STORE, 'o1', 'entregador'), true);
  assert.equal(chat.markRead(messages, STORE, 'o1', 'entregador'), false);
});

test('cada pedido mantém no máximo 200 mensagens, as mais recentes', () => {
  const messages = Array.from({ length: 250 }, (_, i) =>
    chat.buildMessage({ storeId: STORE, orderId: 'o1', author: 'loja', text: `m${i}`, now: 1_700_000_000_000 + i })
  );
  const trimmed = chat.trimMessages(messages);
  assert.equal(trimmed.length, chat.MAX_MESSAGES_PER_ORDER);
  assert.equal(trimmed.at(-1).text, 'm249');
  assert.equal(trimmed[0].text, 'm50');
});

test('o estado da rota realmente grava e lê as mensagens do chat', () => {
  const route = fs.readFileSync('src/app/api/v1/logistics/[action]/route.ts', 'utf8');
  assert.match(route, /let liveMessages: any\[\] = \[\];/);
  assert.match(route, /messages: liveMessages,/);
  assert.match(route, /case 'order-chat': \{/);
  assert.match(route, /case 'order-chat-send': \{/);
  assert.match(route, /case 'admin-order-chat': \{/);
  assert.match(route, /case 'admin-order-chat-send': \{/);
  assert.match(route, /'order-chat', 'order-chat-send',/);
  assert.match(route, /if \(!driverOwnsOrder\(auth, driverStore, orderId\)\)/);
  assert.match(route, /if \(!orderHasLogistics\(adminStore, orderId\)\)/);
});
