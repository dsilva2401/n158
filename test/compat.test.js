// 1.4.1 was compiled with Babel 6 (es2015), which turned every class and arrow function into
// a plain `function`. Consumers rely on that: server_api calls `new deferResponse()` hundreds of
// times and subclasses MongoModel by calling it as a function. A native arrow function or class
// throws "... is not a constructor" / "cannot be invoked without 'new'".
// This checks every export (and every class method) is still a plain, constructible function.
// Run: node test/compat.test.js
var assert = require('assert');

var passed = 0;
function test (name, fn) {
    try {
        fn();
        passed++;
        console.log('ok - ' + name);
    } catch (err) {
        console.log('not ok - ' + name);
        console.log(err.stack);
        process.exitCode = 1;
    }
}

// True if `new f()` is allowed, without calling f.
function isConstructor (f) {
    try {
        Reflect.construct(String, [], f);
        return true;
    } catch (e) {
        return false;
    }
}

['classes', 'services', 'http-pipeline-handlers'].forEach(function (mod) {
    var exported = require('../' + mod);
    Object.keys(exported).forEach(function (name) {
        var value = exported[name];
        if (typeof value !== 'function') return;
        test(mod + '.' + name + ' can be called with new', function () {
            assert.ok(isConstructor(value), mod + '.' + name + ' is not a constructor');
        });
        Object.getOwnPropertyNames(value.prototype || {}).forEach(function (m) {
            var method = Object.getOwnPropertyDescriptor(value.prototype, m).value;
            if (m === 'constructor' || typeof method !== 'function') return;
            test(mod + '.' + name + '.prototype.' + m + ' is a plain function', function () {
                assert.ok(isConstructor(method), m + ' is not a plain function');
            });
        });
    });
});

test('classes can be called as functions by ES5 subclasses (no native class)', function () {
    ['ExpressServer', 'MongoModel', 'ProcessHandler'].forEach(function (name) {
        var src = Function.prototype.toString.call(require('../classes')[name]);
        assert.ok(!/^class\b/.test(src), name + ' is a native class');
    });
});

test('new deferResponse() works like deferResponse()', function () {
    var deferResponse = require('../services').deferResponse;
    var d = new deferResponse();
    assert.strictEqual(typeof d.resolve, 'function');
    assert.strictEqual(typeof d.reject, 'function');
    assert.ok(d.promise && typeof d.promise.then === 'function');
    d.resolve({ ok: 1 });
    assert.deepStrictEqual(d.promise.inspect(), { state: 'fulfilled', value: { ok: 1 } });
    var r = new deferResponse();
    r.reject(404, 'nope');
    assert.deepStrictEqual(r.promise.inspect(), { state: 'rejected', reason: { status: 404, details: 'nope', error: {} } });
});

console.log(passed + ' passed' + (process.exitCode ? ', some FAILED' : ''));
