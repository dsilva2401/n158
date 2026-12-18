// A route whose pipeline guards a staticsPath must guard every file under it, not only the
// route's exact path. Pipeline handlers are mounted with router[method](path) (exact match)
// while statics use router.use(path) (prefix match), so without includeSubpaths a request
// for /app/main.bundle.js reaches express.static without running the guard.
// Run: node test/static-guard.test.js
process.env.NODE_ENV = 'test';
var assert = require('assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var http = require('http');
var ProcessHandler = require('../classes').ProcessHandler;

var dist = fs.mkdtempSync(path.join(os.tmpdir(), 'n158-static-guard-'));
fs.writeFileSync(path.join(dist, 'index.html'), '<html>app</html>');
fs.writeFileSync(path.join(dist, 'main.bundle.js'), 'var secret = 1;');
fs.mkdirSync(path.join(dist, 'assets'));
fs.writeFileSync(path.join(dist, 'assets', 'logo.txt'), 'logo');

var calls = []; // [handlerName, req.method, req.originalUrl]
function guard (ctx, next) {
    calls.push(['guard', ctx.req.method, ctx.req.originalUrl]);
    if (ctx.req.headers['x-session'] !== 'ok') { next(401, { details: 'no session' }); return; }
    next();
}
function redirectOnError (ctx, next) {
    var s = Math.floor((ctx.req.locals.status || 200) / 100);
    if (s === 4 || s === 5) { ctx.res.redirect('/login?prev=' + encodeURIComponent(ctx.req.originalUrl)); return; }
    next();
}
// Needs a query param the page URL has but its assets don't (like skipInvitationIfAlreadyAccepted):
// must stay exact-path only.
function pageOnly (ctx, next) {
    calls.push(['pageOnly', ctx.req.method, ctx.req.originalUrl]);
    if (!ctx.req.query.id) { next(400, 'missing id'); return; }
    next();
}

var settings = {
    httpServers: [{
        name: 'web', ports: { http: 0 },
        routers: [{
            name: 'webapps', path: '/',
            routes: [
                { method: 'GET', path: '/guarded', pipeline: [
                    { handler: guard, includeSubpaths: true },
                    { handler: redirectOnError, includeSubpaths: true },
                    { staticsPath: dist }
                ] },
                { method: 'GET', path: '/legacy', pipeline: [ // no includeSubpaths: old behavior
                    { handler: guard },
                    { handler: redirectOnError },
                    { staticsPath: dist }
                ] },
                { method: 'GET', path: '/mixed', pipeline: [
                    { handler: guard, includeSubpaths: true },
                    { handler: redirectOnError, includeSubpaths: true },
                    { handler: pageOnly },
                    { handler: redirectOnError },
                    { staticsPath: dist }
                ] },
                { method: 'GET', path: '/open', pipeline: [{ staticsPath: dist }] },
                { method: 'POST', path: '/guarded/action', pipeline: [
                    { handler: function (ctx, next) { next(201, { posted: true }); } }
                ] }
            ]
        }]
    }]
};

var port;
function request (method, p, headers) {
    return new Promise(function (resolve, reject) {
        var r = http.request({ host: '127.0.0.1', port: port, method: method, path: p, headers: headers || {} }, function (res) {
            var buf = '';
            res.on('data', function (c) { buf += c; });
            res.on('end', function () { resolve({ status: res.statusCode, location: res.headers.location, text: buf }); });
        });
        r.on('error', reject);
        r.end();
    });
}
var SESSION = { 'x-session': 'ok' };

var cases = [
    ['includeSubpaths: the exact path is still guarded', async function () {
        var r = await request('GET', '/guarded');
        assert.strictEqual(r.status, 302);
        assert.strictEqual(r.location, '/login?prev=%2Fguarded');
    }],
    ['includeSubpaths: files under the path are guarded too', async function () {
        for (var p of ['/guarded/', '/guarded/index.html', '/guarded/main.bundle.js', '/guarded/assets/logo.txt']) {
            var r = await request('GET', p);
            assert.strictEqual(r.status, 302, p + ' -> ' + r.status + ' ' + r.text);
            assert.strictEqual(r.location, '/login?prev=' + encodeURIComponent(p), p);
        }
        var h = await request('HEAD', '/guarded/main.bundle.js');
        assert.strictEqual(h.status, 302, 'HEAD bypassed the guard');
    }],
    ['includeSubpaths: with a session, files are served', async function () {
        assert.strictEqual((await request('GET', '/guarded/main.bundle.js', SESSION)).text, 'var secret = 1;');
        assert.strictEqual((await request('GET', '/guarded/assets/logo.txt', SESSION)).text, 'logo');
        assert.strictEqual((await request('GET', '/guarded/', SESSION)).text, '<html>app</html>');
    }],
    ['includeSubpaths: handlers see the full originalUrl', async function () {
        calls = [];
        await request('GET', '/guarded/main.bundle.js?v=2', SESSION);
        assert.deepStrictEqual(calls, [['guard', 'GET', '/guarded/main.bundle.js?v=2']]);
    }],
    ['includeSubpaths: other methods and sibling routes are not intercepted', async function () {
        calls = [];
        var r = await request('POST', '/guarded/action');
        assert.strictEqual(r.status, 201);
        assert.deepStrictEqual(calls, []);
        var o = await request('GET', '/guarded-not-a-child/x.js'); // prefix match is per path segment
        assert.strictEqual(o.status, 404);
        assert.deepStrictEqual(calls, []);
    }],
    ['without includeSubpaths, behavior is unchanged (only the exact path runs the pipeline)', async function () {
        assert.strictEqual((await request('GET', '/legacy')).status, 302);
        var r = await request('GET', '/legacy/main.bundle.js');
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.text, 'var secret = 1;');
    }],
    ['mixed: subpath steps guard assets, exact-path-only steps do not run on them', async function () {
        calls = [];
        var asset = await request('GET', '/mixed/main.bundle.js', SESSION);
        assert.strictEqual(asset.status, 200, asset.text);
        assert.deepStrictEqual(calls, [['guard', 'GET', '/mixed/main.bundle.js']]);
        assert.strictEqual((await request('GET', '/mixed/main.bundle.js')).status, 302);
        assert.strictEqual((await request('GET', '/mixed', SESSION)).status, 302); // pageOnly: no id -> 400 -> redirect
        var page = await request('GET', '/mixed?id=1', SESSION);
        assert.notStrictEqual(page.status, 302, page.location);
    }],
    ['unguarded statics still serve', async function () {
        assert.strictEqual((await request('GET', '/open/main.bundle.js')).status, 200);
    }]
];

(async function () {
    var ph = new ProcessHandler(settings);
    await ph.startHTTPServers();
    port = ph.httpServersMap.web.server.httpServer.address().port;
    var passed = 0;
    for (var i = 0; i < cases.length; i++) {
        try {
            await cases[i][1]();
            passed++;
            console.log('ok - ' + cases[i][0]);
        } catch (err) {
            console.log('not ok - ' + cases[i][0]);
            console.log(err.stack);
            process.exitCode = 1;
        }
    }
    console.log(passed + ' passed' + (process.exitCode ? ', some FAILED' : ''));
    ph.httpServersMap.web.server.httpServer.close();
    fs.rmSync(dist, { recursive: true, force: true });
})().catch(function (err) {
    console.error(err);
    process.exit(1);
});
