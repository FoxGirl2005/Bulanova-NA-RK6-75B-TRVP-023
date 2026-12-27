const $ = id => document.getElementById(id);
let state;
let noticeTimer;
const escape = value => String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const dateLabel = value => value.split('-').reverse().join('.');
async function api(path, method='GET', data) {
  const res = await fetch('/api/'+path,{method,headers:{'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
  const result = await res.json();
  if (!res.ok) throw new Error(result.error);
  return result;
}
function notify(message, warning=false) {
  clearTimeout(noticeTimer);
  $('notice').className=warning?'warning':'';
  $('notice').hidden=false;
  $('notice-message').textContent=message;
  if(!warning) noticeTimer=setTimeout(hideNotice,4500);
}
function hideNotice() {
  clearTimeout(noticeTimer);
  $('notice').hidden=true;
}
$('notice-close').onclick=hideNotice;
function choose({title, description, mark, options}) {
  const modal = $('decision');
  $('decision-title').textContent = title;
  $('decision-description').textContent = description;
  $('decision-mark').textContent = mark;
  $('decision-actions').replaceChildren(...options.map(option => {
    const button = document.createElement('button');
    button.value = option.value;
    button.textContent = option.label;
    button.className = option.className || '';
    return button;
  }));
  modal.returnValue = 'cancel';
  return new Promise(resolve => {
    modal.addEventListener('close', () => resolve(modal.returnValue), {once:true});
    modal.showModal();
  });
}
function confirmAction(title,description,label,destructive=false) {
  return choose({title,description,mark:destructive?'!':'✿',options:[
    {label:'Отмена',value:'cancel',className:'outline'},
    {label,value:'confirm',className:destructive?'delete-confirm':'green'}
  ]});
}
async function mergeFlowers(orderId,flowerId,quantity) {
  const latest=await api('state');
  if(!latest.mergeSupported) throw new Error('Запущена прежняя версия сервера. Закройте окно start.cmd, запустите его заново и обновите страницу.');
  return api('items/merge','POST',{order_id:orderId,flower_id:flowerId,quantity});
}
async function refresh() {
  state=await api('state');
  $('date').textContent=dateLabel(state.date);
  $('order-count').textContent='Всего: '+state.orders.length;
  $('stock-count').textContent='Видов: '+state.flowers.length;
  $('flowers').innerHTML=state.flowers.map(f=>`<div class="stock-row"><div class="stock-head"><span>${escape(f.name)}</span><span>${f.available} шт.</span></div><div class="bar"><span style="width:${f.stock?100*f.available/f.stock:0}%"></span></div><div class="meta">Всего ${f.stock} · В резерве ${f.reserved}</div></div>`).join('');
  $('orders').innerHTML=state.orders.map(o=>{
    const items=state.items.filter(i=>i.order_id===o.id);
    const mergeControls=state.flowers.filter(f=>items.filter(i=>i.flower_id===f.id).length>1).map(f=>`<button class="small green" data-action="merge-existing" data-id="${items.find(i=>i.flower_id===f.id).id}">Объединить · ${escape(f.name)}</button>`).join('');
    return `<article class="card"><div class="card-top"><div><div class="customer">${escape(o.customer)}</div><span class="date">${dateLabel(o.date)}</span><div class="meta">ID: ${escape(o.id)}</div></div><div class="actions"><button class="small outline" data-action="edit-order" data-id="${o.id}">Изменить</button><button class="small danger" data-action="delete-order" data-id="${o.id}">Удалить</button></div></div><div class="items">${items.length?items.map(i=>`<div class="item"><div><span class="item-name">${escape(state.flowers.find(f=>f.id===i.flower_id).name)} · ${i.quantity} шт.</span><div class="meta">ID: ${escape(i.id)}</div></div><div class="actions"><button class="small outline" data-action="edit-item" data-id="${i.id}">Изменить</button><button class="small outline" data-action="move-item" data-id="${i.id}">Перенести</button><button class="small danger" data-action="delete-item" data-id="${i.id}">Удалить</button></div></div>`).join(''):'<p class="hint">В заказе пока нет цветов.</p>'}</div><div class="card-actions"><button class="small outline" data-action="add-item" data-id="${o.id}">＋ Добавить цветы</button>${mergeControls}</div></article>`;
  }).join('')||'<div class="empty">Список заказов пуст. Создайте первый заказ.</div>';
  if(!state.mergeSupported) {
    notify('Открыта старая версия сервера. Перейдите на http://localhost:3001 или перезапустите start.cmd.',true);
    $('new-order').disabled=true;
    $('advance').disabled=true;
    $('orders').querySelectorAll('button').forEach(button=>button.disabled=true);
  }
}
function dialog(title,html,save) {
  $('modal-title').textContent=title;
  $('fields').innerHTML=html;
  $('form-error').textContent='';
  $('form').onsubmit=async event=>{
    event.preventDefault();
    const button=$('form').querySelector('[type=submit]');
    button.disabled=true;
    try { const result=await save(Object.fromEntries(new FormData($('form')))); if(result===false)return; $('modal').close(); await refresh(); notify(result?.notification||'Изменения сохранены'); }
    catch(error) { $('form-error').textContent=error.message; }
    finally {button.disabled=false;}
  };
  $('modal').showModal();
}
function orderForm(o) {
  dialog(o?'Изменить заказ':'Новый заказ',`<label>ФИО заказчика<input name="customer" required maxlength="150" value="${escape(o?.customer||'')}"></label><label>Дата заказа<input type="date" name="date" required min="${state.date}" value="${o?.date||state.date}"></label>`,data=>api(o?'orders/'+o.id:'orders',o?'PUT':'POST',data));
}
function itemForm(orderId,i) {
  dialog(i?'Изменить позицию':'Добавить цветы',`<label>Вид цветка<select name="flower_id">${state.flowers.map(f=>`<option value="${f.id}" ${i?.flower_id===f.id?'selected':''}>${escape(f.name)} (доступно ${f.available+(i?.flower_id===f.id?i.quantity:0)})</option>`).join('')}</select></label><label>Количество, шт.<input name="quantity" type="number" min="1" step="1" required value="${i?.quantity||1}"></label>`,async data=>{
    const payload={order_id:orderId,flower_id:Number(data.flower_id),quantity:Number(data.quantity)};
    if(!i) {
      const latest=await api('state');
      const flower=latest.flowers.find(f=>f.id===payload.flower_id);
      if(payload.quantity>flower.available) {
        throw new Error(`Недостаточно цветов: «${flower.name}». Доступно ${flower.available} шт.`);
      }
      const same=latest.items.filter(row=>row.order_id===orderId && row.flower_id===payload.flower_id);
      if(same.length) {
        const name=flower.name;
        const quantity=same.reduce((total,row)=>total+row.quantity,0);
        const choice=await choose({
          title:'Объединить цветы?',
          description:`«${name}» уже есть в заказе: ${quantity} шт. Объединить с новой партией (${payload.quantity} шт.) в одну позицию или сохранить отдельно?`,
          mark:'✿',
          options:[
            {label:'Отмена',value:'cancel',className:'outline'},
            {label:'Отдельно',value:'separate',className:'outline'},
            {label:'Объединить',value:'merge'}
          ]
        });
        if(choice==='cancel')return false;
        if(choice==='merge') {
          const merged=await mergeFlowers(orderId,payload.flower_id,payload.quantity);
          return {notification:`${name} — объединено в одну позицию: ${merged.quantity} шт.`};
        }
      }
    }
    return api(i?'items/'+i.id:'items',i?'PUT':'POST',payload);
  });
}
function moveForm(i) {
  const others=state.orders.filter(o=>o.id!==i.order_id);
  if (!others.length) return notify('Для переноса нужен еще один заказ.',true);
  dialog('Перенести позицию',`<label>Заказ назначения<select name="order_id">${others.map(o=>`<option value="${o.id}">${escape(o.customer)} · ${dateLabel(o.date)}</option>`).join('')}</select></label>`,data=>api('items/'+i.id,'PUT',{...i,order_id:data.order_id}));
}
async function remove(path,title,message) {
  if (await confirmAction(title,message,'Удалить',true)!=='confirm') return;
  await api(path,'DELETE'); await refresh(); notify('Удалено');
}
$('cancel').onclick=()=>$('modal').close();
$('new-order').onclick=()=>orderForm();
$('advance').onclick=async()=>{
  $('advance').disabled=true;
  try {if(await confirmAction('Перейти на следующий день?','Заказы текущего дня будут отгружены, а на склад поступят новые цветы.','Перейти')!=='confirm')return; const result=await api('day/advance','POST'); await refresh(); notify('Отгружено заказов: '+result.shipped+'. На склад поступили новые цветы.');}
  catch(error){notify(error.message,true);}
  finally{$('advance').disabled=false;}
};
$('orders').onclick=async event=>{
  const button=event.target.closest('button[data-action]');
  if (!button) return;
  const {action,id}=button.dataset;
  const o=state.orders.find(o=>o.id===id);
  const i=state.items.find(i=>i.id===id);
  try {
    if(action==='edit-order') orderForm(o);
    if(action==='add-item') itemForm(id);
    if(action==='edit-item') itemForm(i.order_id,i);
    if(action==='move-item') moveForm(i);
    if(action==='merge-existing') {
      const name=state.flowers.find(f=>f.id===i.flower_id).name;
      if(await confirmAction('Объединить позиции?',`Все позиции «${name}» в этом заказе будут объединены с сохранением общего количества.`,'Объединить')==='confirm') {
        const merged=await mergeFlowers(i.order_id,i.flower_id,0);
        await refresh(); notify(`${name} — объединено в одну позицию: ${merged.quantity} шт.`);
      }
    }
    if(action==='delete-order') await remove('orders/'+id,'Удалить заказ?','Все позиции этого заказа будут удалены, а зарезервированные цветы станут доступны.');
    if(action==='delete-item') await remove('items/'+id,'Удалить цветы из заказа?','Позиция будет удалена, а цветы вернутся в доступный остаток.');
  } catch(error){notify(error.message,true);}
};
refresh().catch(error=>notify(error.message,true));
