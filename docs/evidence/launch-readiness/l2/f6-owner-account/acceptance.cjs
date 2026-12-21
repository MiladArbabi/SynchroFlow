const { chromium } = require(
  process.cwd() + '/node_modules/playwright'
);
const fs = require('fs');

const dir = '/private/tmp/f6-owner-evidence';
const base = 'http://127.0.0.1:5175';
const results = [];
const requests = [];
const day = 86400000;

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function scenario(name, fn) {
  try {
    const details = await fn();
    results.push({ name, status: 'PASS', details });
    console.log('PASS', name, JSON.stringify(details || {}));
  } catch (e) {
    results.push({ name, status: 'FAIL', error: e.message });
    console.log('FAIL', name, e.message);
  }
}

(async () => {
  const browser = await chromium.launch({ headless: true });

  async function setup({
    role = 'owner',
    tier = 'growth',
    status = 'trialing',
    days = 10,
    expiry = null,
    connectionState = 'CONNECTED',
    outcome = 'success',
    width = 1280,
    height = 720
  } = {}) {
    const context = await browser.newContext({
      viewport: { width, height },
      serviceWorkers: 'block'
    });

    const user = {
      id: 900001,
      shop_id: 900001,
      role,
      first_name: 'Synthetic',
      email: 'synthetic@example.invalid'
    };

    const encode = obj =>
      Buffer.from(JSON.stringify(obj)).toString('base64url');

    const token = [
      encode({ alg: 'HS256', typ: 'JWT' }),
      encode({
        ...user,
        sub: String(user.id),
        exp: Math.floor(Date.now() / 1000) + 3600
      }),
      'synthetic-local-only'
    ].join('.');

    await context.addInitScript(({ user, token }) => {
      localStorage.setItem('accessToken', token);
      localStorage.setItem('user', JSON.stringify(user));
      localStorage.setItem('shop:900001:ft2-seen', 'true');
      localStorage.setItem('sidenavState', 'expanded');
    }, { user, token });

    const snapshot = {
      shopId: 900001,
      tier,
      subscriptionStatus: status,
      billingProvider: 'shopify',
      trialEndsAt: status === 'trialing'
        ? new Date(Date.now() + (days - 0.1) * day).toISOString()
        : null,
      trialExpiry: expiry,
      modules: [],
      flags: [],
      displayCurrency: 'USD',
      billingCurrency: 'USD',
      locale: 'en-US'
    };

    await context.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      const p = url.pathname;
      const m = req.method();

      const local = ['localhost', '127.0.0.1']
        .includes(url.hostname);

      if (
        local &&
        ['5175', '3100'].includes(url.port) &&
        !p.startsWith('/api/') &&
        ['GET', 'HEAD'].includes(m)
      ) return route.continue();

      requests.push({ path: p, method: m });

      if (!local || !p.startsWith('/api/')) {
        return route.abort();
      }

      let data = {};
      const domain = 'synthetic-shop.myshopify.com';
      let code = 200;

      if (p === '/api/v1/entitlements/me') {
        data = snapshot;
      } else if (p === '/api/v1/lifecycle') {
        data = { phase: 'FT2_READY' };
      } else if (p.includes('/integrations/sync-status')) {
        data = {
          integrationId: 41,
          status: 'COMPLETED',
          connectionState,
          shopDomain: domain,
          recoveryRequestOutstanding: false,
          lastSyncedAt: '2026-12-20T10:00:00Z',
          lastError: null
        };
      } else if (p.endsWith('/disconnect/capability')) {
        data = { canDisconnectShopify: role === 'owner', disconnect: null };
      } else if (p.endsWith('/disconnect') && m === 'POST') {
        if (outcome === 'success') {
          connectionState = 'UNINSTALLED';
          data = {
            status: 'SHOPIFY_DISCONNECTED',
            shopDomain: domain,
            connectionState
          };
        } else {
          code = 502;
          data = { error: 'SHOPIFY_DISCONNECT_OUTCOME_UNKNOWN' };
        }
      } else if (p.includes('/integrations/capabilities')) {
        data = { canManageConnection: role !== 'operator' };
      } else if (p.endsWith('/privacy-requests')) {
        data = { requests: [] };
      } else if (p.endsWith('/notifications/recent')) {
        data = { notifications: [], unread_count: 0 };
      } else if (p.includes('/integrations/capabilities')) {
        code = 403;
        data = { error: 'ACTION_FORBIDDEN' };
      } else if (p.includes('integration')) {
        data = { integrations: [] };
      } else {
        code = 404;
        data = { error: 'MOCK_UNHANDLED' };
      }

      return route.fulfill({ status: code, json: data });
    });

    const page = await context.newPage();
    return { context, page };
  }


  async function run(name, options, fn) {
    await scenario(name, async () => {
      const { context, page } = await setup(options);
      page.setDefaultTimeout(12000);
      try {
        const details = await fn(page);
        await page.waitForTimeout(350);
        await page.screenshot({path: `${dir}/${name}.png`});
        return details;
      } catch (e) {
        await page.waitForTimeout(350);
        await page.screenshot({path: `${dir}/${name}-FAIL.png`}).catch(()=>{});
        throw e;
      } finally {
        await context.close();
      }
    });
  }

  const connections = page => page.goto(
    base + '/settings/connections?connection=shopify',
    {waitUntil:'domcontentloaded'}
  );

  const account = page => page.goto(
    base + '/settings/account',
    {waitUntil:'domcontentloaded'}
  );

  async function accountReady(page) {
    const link = page.locator('a[href^="mailto:contact@lasyncro.com"]');
    await link.waitFor();
    check(new URL(page.url()).pathname === '/settings/account',
      'Incorrect canonical route');
    return link;
  }

  for (const state of ['CONNECTED','REAUTH_REQUIRED']) {
    await run(`reconnect-${state}`, {connectionState:state}, async page => {
      await connections(page);
      const button = page.getByRole('button',{name:'Reconnect Shopify'});
      await button.waitFor();
      const details = await button.evaluate(e => ({
        background:getComputedStyle(e).backgroundColor,
        border:getComputedStyle(e).borderColor,
        classes:e.className
      }));
      check(details.classes.includes(
        state === 'CONNECTED' ? 'MuiButton-outlined' : 'MuiButton-contained'
      ), 'Incorrect button hierarchy');
      if (state === 'CONNECTED') {
        check(details.background === 'rgba(0, 0, 0, 0)' ||
          details.background === 'transparent', 'Secondary button is filled');
      }
      return details;
    });
  }

  await run('disconnect-cancel', {}, async page => {
    await connections(page);
    const before = requests.length;
    await page.getByRole('button',{name:'Disconnect Shopify'}).click();
    await page.getByRole('group',{name:/Uninstall LaSyncro/}).waitFor();
    await page.waitForTimeout(350);
        await page.screenshot({path:`${dir}/disconnect-confirmation.png`});
    await page.getByRole('button',{name:'Cancel',exact:true}).click();
    await page.getByRole('button',{name:'Disconnect Shopify'}).waitFor();
    check(!requests.slice(before).some(r =>
      r.method === 'POST' && r.path.endsWith('/disconnect')
    ), 'Cancellation submitted uninstall');
  });

  for (const outcome of ['success','unknown']) {
    await run(`disconnect-${outcome}`, {outcome}, async page => {
      await connections(page);
      const before = requests.length;
      await page.getByRole('button',{name:'Disconnect Shopify'}).click();
      await page.getByRole('button',{name:'Uninstall from Shopify'}).click();
      await page.getByText(outcome === 'success'
        ? /LaSyncro was uninstalled from synthetic-shop/
        : /couldn’t confirm whether Shopify completed the uninstall/i
      ).waitFor();
      check(requests.slice(before).filter(r =>
        r.method === 'POST' && r.path.endsWith('/disconnect')
      ).length === 1, 'Expected one mocked uninstall request');
    });
  }

  for (const role of ['owner','admin','operator']) {
    for (const tier of ['starter','growth']) {
      await run(`account-${role}-${tier}`, {
        role,tier,status:'active'
      }, async page => {
        await account(page);
        if (role === 'owner') {
          const link = await accountReady(page);
          return {href:await link.getAttribute('href')};
        }
        await page.waitForURL(role === 'operator' ? '**/warehouse' : '**/overview');
        check(await page.locator('a[href^="mailto:contact@lasyncro.com"]').count() === 0, 'Non-owner admitted');

      });
    }
  }

  await run('account-settings-navigation', {}, async page => {
    await connections(page);
    const entry = page.getByRole('link',{name:'Account',exact:true})
      .or(page.getByRole('button',{name:'Account',exact:true}));
    await entry.first().click();
    await accountReady(page);
  });

  await run('account-profile-shortcut', {}, async page => {
    await page.goto(base+'/alerts',{waitUntil:'domcontentloaded'});
    await page.locator('[aria-haspopup="menu"][aria-expanded]').filter({
      hasText:'Synthetic'
    }).first().click();
    await page.getByRole('menuitem',{name:'Account',exact:true}).click();
    await accountReady(page);
    await page.waitForTimeout(350);
        await page.screenshot({path:`${dir}/account-profile-open.png`});
    await page.getByRole('button',{name:'Close settings'}).click();
    await page.waitForURL('**/alerts');
  });

  await run('account-mobile', {width:390,height:844}, async page => {
    await account(page);
    await accountReady(page);
    const dimensions = await page.evaluate(()=>({
      viewport:innerWidth,
      document:document.documentElement.scrollWidth
    }));
    check(dimensions.document <= dimensions.viewport,'Horizontal overflow');
    return dimensions;
  });


  // Preserve owner/admin navigation and authorized search.
  for (const role of ['owner','admin']) {
    await run(`settings-search-${role}`, {role}, async page => {
      await connections(page);

      const nav = page.getByRole('navigation',{name:'Settings sections'});
      await nav.waitFor();
      const buttons = nav.getByRole('button');
      const count = await buttons.count();
      check(count === (role === 'owner' ? 11 : 10),`Existing settings destinations changed: ${count}`);

      const search = page.getByRole('textbox',{name:'Search settings'});
      await search.fill('Connections');
      check(await buttons.count() === 1,'Incorrect search result');
      await buttons.first().click();
      await page.waitForURL('**/settings/connections');

      return {originalDestinations:count,destination:page.url()};
    });
  }

  await run('operator-account-shortcut-absent', {role:'operator'}, async page => {
    await page.goto(base+'/warehouse',{waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:'Log out'}).waitFor();
    check(await page.getByRole('button',{name:'Account',exact:true}).count() === 0, 'Operator shortcut visible');
  });

  // Verify actual rendered warning treatment and historical sync presentation.
  await run('uninstalled-status-presentation',
    {connectionState:'UNINSTALLED'}, async page => {
      await connections(page);
      const badge = page.locator('.MuiChip-root').filter({
        hasText:/^Uninstalled$/
      });
      await badge.waitFor();

      const colors = await badge.evaluate(e => {
        const style = getComputedStyle(e);
        const probe = document.createElement('span');
        probe.style.backgroundColor = 'var(--warning-ghost)';
        probe.style.color = 'var(--warning-text)';
        e.appendChild(probe);
        const expected = getComputedStyle(probe);
        const result = {
          background:style.backgroundColor,
          foreground:style.color,
          expectedBackground:expected.backgroundColor,
          expectedForeground:expected.color
        };
        probe.remove();
        return result;
      });

      check(colors.background === colors.expectedBackground,
        'Uninstalled background is not warning');
      check(colors.foreground === colors.expectedForeground,
        'Uninstalled foreground is not warning');

      const sync = page.locator('dl').filter({
        has:page.locator('dt').filter({hasText:'Last sync status'})
      });
      await sync.waitFor();

      return colors;
    });

  await run('account-deletion-action', {}, async page => {
    await account(page);
    const link = await accountReady(page);

    const details = await link.evaluate(e => {
      const style = getComputedStyle(e);
      return {
        href:e.getAttribute('href'),
        color:style.color,
        border:style.borderColor,
        background:style.backgroundColor
      };
    });

    check(details.href ===
      'mailto:contact@lasyncro.com?subject=Account%20deletion%20request',
      'Incorrect deletion destination');
    check(details.color === details.border,'Incorrect outline treatment');
    check(details.background === 'rgba(0, 0, 0, 0)',
      'Deletion action should be outlined');

    // Observe activation while preventing external mail-client launch.
    await link.evaluate(e => {
      window.__deletionActivation = null;
      e.addEventListener('click', event => {
        event.preventDefault();
        window.__deletionActivation = e.getAttribute('href');
      }, {once:true});
    });

    const before = requests.length;
    await link.click();
    check(await page.evaluate(()=>window.__deletionActivation) === details.href,
      'Deletion link did not activate');
    check(!requests.slice(before).some(r =>
      ['POST','PUT','PATCH','DELETE'].includes(r.method)),
      'Deletion link unexpectedly submitted a mutation');

    return details;
  });

  await run('account-dark-mode', {}, async page => {
    await page.goto(base+'/alerts',{waitUntil:'domcontentloaded'});
    await page.getByText('Dark mode',{exact:true}).click();
    await account(page);
    await accountReady(page);
    await page.waitForTimeout(350);

    const colors = await page.getByRole('dialog').evaluate(e => ({
      background:getComputedStyle(e).backgroundColor,
      color:getComputedStyle(e).color,
      themeBackground:getComputedStyle(e).getPropertyValue('--bg').trim()
    }));

    return colors;
  });


  fs.writeFileSync(`${dir}/results.json`,
    JSON.stringify({results,requests},null,2));
  await browser.close();

  console.log('\nSUMMARY', {
    passed:results.filter(r=>r.status==='PASS').length,
    failed:results.filter(r=>r.status==='FAIL').length
  });
})().catch(e=>{console.error(e);process.exitCode=1});
