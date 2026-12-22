import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined,headless:true,args:['--no-sandbox']});
try {
  const page=await browser.newPage({viewport:{width:390,height:840},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  await page.addInitScript(()=>{window.Capacitor={getPlatform:()=> 'android'};});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  const base=JSON.parse(readFileSync('public/data/recipes/pilaf.json','utf8'));
  let remote={...base,id:'sync-test-pilaf',name:'Тестовый рецепт'};
  function body(){return JSON.stringify(remote);}
  await page.route('https://api.github.com/repos/Jealfe/moya-kuhnya/contents/recipes-inbox?ref=main',async route=>{
    const bytes=Buffer.from(body());
    const sha=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
    await route.fulfill({json:[{name:'test.json',type:'file',size:bytes.length,sha}]});
  });
  await page.route('https://raw.githubusercontent.com/Jealfe/moya-kuhnya/main/recipes-inbox/test.json*',route=>route.fulfill({contentType:'application/json',body:body()}));
  const go=route=>page.goto('http://127.0.0.1:4174/#/'+route);
  async function check(){
    await go('recipes');
    if (!await page.locator('.recipe-add-menu').evaluate(el=>el.open)) await page.locator('.recipe-add-menu summary').click();
    await page.getByRole('button',{name:'Проверить GitHub',exact:true}).click();
  }
  await check();
  await page.getByText('Добавлено новых рецептов: 1.',{exact:true}).waitFor();
  await go('recipe/'+remote.id);
  await page.locator('.detail-menu summary').click();
  await page.getByRole('link',{name:'Редактировать рецепт'}).click();
  await page.locator('#editor-form [name="name"]').fill('Мой тестовый рецепт');
  await page.getByRole('button',{name:'Сохранить рецепт',exact:true}).click();
  await page.getByRole('heading',{name:'Мой тестовый рецепт',exact:true}).waitFor();
  await check();
  await page.getByText('Сохранено личных версий: 1.',{exact:true}).waitFor();
  assert.equal(await page.locator('#sync-conflicts').count(),0);
  remote={...remote,name:'Новая версия тестового рецепта',description:'Изменение только в GitHub'};
  await check();
  await page.locator('#sync-conflicts').waitFor();
  await page.getByText('Твоя версия: Мой тестовый рецепт',{exact:false}).waitFor();
  await page.locator('#sync-conflicts details summary').click();
  await page.getByText('Изменение только в GitHub',{exact:true}).waitFor();
  await page.locator('#sync-conflicts .select-trigger').click();
  await page.getByRole('button',{name:'Сохранить обе версии',exact:true}).click();
  await page.getByRole('button',{name:'Применить выбранное'}).click();
  await page.getByText('Обновлено: 0 · Оставлено своих: 0 · Копий: 1',{exact:true}).waitFor();
  await page.reload();
  await page.getByRole('searchbox').fill('тестов');
  await page.getByText('Мой тестовый рецепт',{exact:true}).waitFor();
  await page.getByText('Новая версия тестового рецепта (GitHub)',{exact:true}).waitFor();
  await check();
  await page.getByText('Сохранено личных версий: 1.',{exact:true}).waitFor();
  assert.equal(await page.locator('#sync-conflicts').count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS: Android recipe editor, unchanged sync, actual conflict, compare, both copies, persistence, no duplicate prompt');
} finally {await browser.close();}
