import * as THREE from 'three';
import { GLTFLoader } from 'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/loaders/GLTFLoader.js';

const root = document.getElementById('game');
const loading = document.getElementById('loading');
const progress = document.getElementById('loading-progress');
const hud = document.getElementById('hud');
const modalRoot = document.getElementById('modal-root');
const cashEl = document.getElementById('cash');
const objectiveEl = document.getElementById('objective');
const promptEl = document.getElementById('prompt');
const promptText = document.getElementById('prompt-text');
const vehicleHud = document.getElementById('vehicle-hud');
const toastEl = document.getElementById('toast');

const STARTING_CASH = 100000;
const gltfLoader = new GLTFLoader();
const assetCache = new Map();
const pendingAssetLoads = [];

function getAsset(file) {
  if (!assetCache.has(file)) {
    const url = new URL('./assets/' + file, import.meta.url).href;
    assetCache.set(file, gltfLoader.loadAsync(url).then(result => result.scene));
  }
  return assetCache.get(file).then(model => model.clone(true));
}
function mountAsset(file, parent, options = {}) {
  const task = getAsset(file).then(model => {
    const bounds = new THREE.Box3().setFromObject(model);
    const size = bounds.getSize(new THREE.Vector3());
    const center = bounds.getCenter(new THREE.Vector3());
    const targetWidth = options.width || 10;
    const targetDepth = options.depth || 10;
    const scale = Math.min(targetWidth / Math.max(size.x, 0.001), targetDepth / Math.max(size.z, 0.001));
    model.scale.setScalar(scale);
    model.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);
    model.rotation.y = options.rotationY || 0;
    model.traverse(node => {
      if (node.isMesh) {
        node.castShadow = true;
        node.receiveShadow = true;
        node.frustumCulled = true;
      }
    });
    parent.add(model);
    return model;
  }).catch(error => {
    console.warn('3D asset could not be loaded:', file, error);
    return null;
  });
  pendingAssetLoads.push(task);
  return task;
}
const SAVE_KEY = 'auto-empire-save-v1';
const clamp = (v,a,b)=>Math.max(a,Math.min(b,v));
const money = v=>Math.round(v).toLocaleString('ru-RU')+' ₽';
const dist2 = (a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
const state = {
  cash: STARTING_CASH,
  reputation: 0,
  carOwned: false,
  carSold: false,
  carListed: false,
  carPrice: 92000,
  carCondition: 66,
  engineCondition: 72,
  bodyCondition: 61,
  listingFeePaid: false,
  customerReady: false,
  customerMood: 0,
  sales: 0,
  currentVehicle: null,
  inVehicle: false,
  muted: false,
  tutorialStep: 0,
  totalProfit: 0,
  dealCost: 0
};
function loadSave(){
  try{
    const saved=JSON.parse(localStorage.getItem(SAVE_KEY)||'null');
    if(saved && typeof saved.cash==='number'){
      Object.assign(state,saved);
      state.currentVehicle=null;
      state.inVehicle=false;
    }
  }catch(e){console.warn('Save could not be loaded',e);}
}
function save(){
  const data={cash:state.cash,reputation:state.reputation,carOwned:state.carOwned,carSold:state.carSold,carListed:state.carListed,carPrice:state.carPrice,carCondition:state.carCondition,engineCondition:state.engineCondition,bodyCondition:state.bodyCondition,listingFeePaid:state.listingFeePaid,customerReady:state.customerReady,customerMood:state.customerMood,sales:state.sales,tutorialStep:state.tutorialStep,totalProfit:state.totalProfit,dealCost:state.dealCost};
  try{localStorage.setItem(SAVE_KEY,JSON.stringify(data));}catch(e){console.warn('Save failed',e);}
}
loadSave();

const scene=new THREE.Scene();
scene.background=new THREE.Color(0x9fc3d0);
scene.fog=new THREE.Fog(0x9fc3d0,105,245);
const camera=new THREE.PerspectiveCamera(62,innerWidth/innerHeight,.1,260);
const renderer=new THREE.WebGLRenderer({antialias:true,powerPreference:'high-performance'});
renderer.setPixelRatio(Math.min(devicePixelRatio,1.55));
renderer.setSize(innerWidth,innerHeight);
renderer.shadowMap.enabled=true;
renderer.shadowMap.type=THREE.PCFSoftShadowMap;
renderer.outputColorSpace=THREE.SRGBColorSpace;
renderer.toneMapping=THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure=1.0;
root.appendChild(renderer.domElement);
scene.add(new THREE.HemisphereLight(0xe5f4ff,0x62685d,1.45));
scene.add(new THREE.AmbientLight(0xffffff,0.28));
const sun=new THREE.DirectionalLight(0xffe2bd,2.7);
sun.position.set(-45,70,30);sun.castShadow=true;sun.shadow.mapSize.set(2048,2048);
sun.shadow.camera.left=-90;sun.shadow.camera.right=90;sun.shadow.camera.top=90;sun.shadow.camera.bottom=-90;
sun.shadow.bias=-.0002;scene.add(sun);

function mat(color,rough=.8,metal=0){return new THREE.MeshStandardMaterial({color,roughness:rough,metalness:metal});}
function surfaceTexture(base,kind) {
  const canvas=document.createElement('canvas');canvas.width=512;canvas.height=512;
  const ctx=canvas.getContext('2d');ctx.fillStyle=base;ctx.fillRect(0,0,512,512);
  for(let i=0;i<4600;i++){
    const shade=Math.random()>.5?255:0;
    ctx.globalAlpha=.025+Math.random()*.08;
    ctx.fillStyle=shade?'#ffffff':'#000000';
    const size=kind==='road'?1+Math.random()*2:2+Math.random()*5;
    ctx.fillRect(Math.random()*512,Math.random()*512,size,size);
  }
  if(kind==='road'){
    ctx.globalAlpha=.08;ctx.strokeStyle='#c8c4b8';ctx.lineWidth=1;
    for(let i=0;i<22;i++){const x=Math.random()*512,y=Math.random()*512;ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x+10+Math.random()*42,y+Math.random()*3);ctx.stroke();}
  }
  ctx.globalAlpha=1;
  const texture=new THREE.CanvasTexture(canvas);
  texture.colorSpace=THREE.SRGBColorSpace;
  texture.wrapS=texture.wrapT=THREE.RepeatWrapping;
  texture.repeat.set(kind==='road'?18:kind==='grass'?28:9,kind==='road'?3:kind==='grass'?28:7);
  texture.anisotropy=renderer.capabilities.getMaxAnisotropy();
  return texture;
}
const materials={
  grass:new THREE.MeshStandardMaterial({map:surfaceTexture('#64765a','grass'),roughness:1}),
  road:new THREE.MeshStandardMaterial({map:surfaceTexture('#303638','road'),roughness:.98}),
  concrete:new THREE.MeshStandardMaterial({map:surfaceTexture('#aaa79d','concrete'),roughness:.95}),
  line:mat(0xe7e2ca),white:mat(0xe8e4d7),dark:mat(0x20292b),
  glass:new THREE.MeshPhysicalMaterial({color:0x55717a,roughness:.16,metalness:.12,transparent:true,opacity:.9}),
  wood:mat(0x80674a),roof:mat(0x39464a),leaf:mat(0x536d50),trunk:mat(0x5c4a38),yellow:mat(0xd5a64f),lime:mat(0xc8ed78)
};
function box(parent,x,y,z,w,h,d,material,opts={}){const m=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),material);m.position.set(x,y,z);m.castShadow=opts.cast!==false;m.receiveShadow=true;parent.add(m);return m;}
function cylinder(parent,x,y,z,r,h,material,segments=12){const m=new THREE.Mesh(new THREE.CylinderGeometry(r,r,h,segments),material);m.position.set(x,y,z);m.castShadow=true;m.receiveShadow=true;parent.add(m);return m;}
function labelTexture(text,bg='#1e3031',fg='#d8f09c'){
  const c=document.createElement('canvas');c.width=512;c.height=128;const ctx=c.getContext('2d');
  ctx.fillStyle=bg;ctx.fillRect(0,0,512,128);ctx.fillStyle=fg;ctx.font='800 52px Manrope,Arial';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(text,256,66);
  const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;return new THREE.MeshBasicMaterial({map:t});
}
function sign(parent,text,x,y,z,w=8,h=1.3,bg='#1e3031',fg='#d8f09c'){
  const panel=box(parent,x,y,z,w,h,.22,labelTexture(text,bg,fg),{cast:false});
  return panel;
}
function makeBuilding(x,z,w,d,height,wallColor,roofColor,name,assetFile,rotationY=0){
  const g=new THREE.Group();g.position.set(x,0,z);scene.add(g);
  mountAsset(assetFile,g,{width:w,depth:d,rotationY});
  return g;
}

const ground=box(scene,0,-.55,0,190,1,190,materials.grass,{cast:false});
const roadMat=materials.road;
box(scene,0,-.01,-8,156,.12,13,roadMat,{cast:false});
box(scene,0,.0,17,13,.12,76,roadMat,{cast:false});
for(let x=-74;x<=74;x+=8){box(scene,x,.07,-8,.22,.025,4.6,materials.line,{cast:false});}
for(let z=-17;z<=52;z+=8){box(scene,.0,.07,z,4.6,.025,.22,materials.line,{cast:false});}
for(let x=-76;x<=76;x+=12){box(scene,x,.055,-15,.16,.07,1.6,materials.white,{cast:false});}
for(let z=-18;z<=53;z+=12){box(scene,7,.055,z,1.6,.07,.16,materials.white,{cast:false});}
box(scene,0,.025,-16.0,156,.18,2.1,materials.concrete,{cast:false});
box(scene,0,.025,.0,2.1,.18,76,materials.concrete,{cast:false});
box(scene,-7.7,.025,17,2.1,.18,76,materials.concrete,{cast:false});
box(scene,7.7,.025,17,2.1,.18,76,materials.concrete,{cast:false});

const dealership=makeBuilding(-31,-28,20,13,6.2,0xc0ad8e,0x46534c,'АВТОСАЛОН','dealership.glb',Math.PI);
box(dealership,-31+2,3.5,-21.38,6,.22,.08,materials.lime,{cast:false});
const showroomDesk=new THREE.Group();showroomDesk.position.set(-28,0,-19.2);scene.add(showroomDesk);box(showroomDesk,0,.92,0,2.4,.16,1.05,materials.wood);for(const dx of [-1,1])for(const dz of [-.38,.38])box(showroomDesk,dx,.45,dz,.12,.9,.12,materials.dark);box(showroomDesk,0,1.12,-.12,1.05,.08,.72,materials.dark);box(showroomDesk,0,1.58,-.38,1.0,.72,.12,materials.dark);box(showroomDesk,0,1.58,-.3,.88,.55,.025,materials.glass,{cast:false});const laptopGlow=new THREE.Mesh(new THREE.BoxGeometry(.78,.02,.4),materials.lime);laptopGlow.position.set(0,1.18,-.12);showroomDesk.add(laptopGlow);
const workshop=makeBuilding(-4,-28,18,13,6.8,0x89958d,0x46545b,'АВТОСЕРВИС','workshop.glb',Math.PI);
const market=makeBuilding(31,30,17,12,5.2,0xb7a17b,0x5b5144,'АВТОРЫНОК','market.glb',0);
const busStop=new THREE.Group();busStop.position.set(39,0,-5);scene.add(busStop);
mountAsset('bus-stop.glb',busStop,{width:5.2,depth:4.4,rotationY:0});
const junk=new THREE.Group();junk.position.set(-34,0,34);scene.add(junk);
mountAsset('scrapyard.glb',junk,{width:28,depth:23,rotationY:0});

function tree(x,z,s=1){
  const g=new THREE.Group();g.position.set(x,0,z);scene.add(g);
  mountAsset('tree.glb',g,{width:4.5*s,depth:4.5*s,rotationY:Math.random()*Math.PI*2});
}
function shrub(x,z,s=1){
  const g=new THREE.Group();g.position.set(x,0,z);scene.add(g);
  mountAsset('shrubs.glb',g,{width:3.2*s,depth:2.3*s,rotationY:Math.random()*Math.PI*2});
}
for(const [x,z] of [[-52,-34],[-53,-21],[-15,-42],[8,-42],[50,-22],[54,2],[47,43],[10,49],[-55,28],[-56,44],[-14,42],[-41,-9],[-18,9],[52,17]])tree(x,z,.8+Math.random()*.4);
for(const [x,z] of [[-46,-30],[-38,-20],[-17,-36],[13,-34],[48,-14],[50,32],[-50,33],[-16,48],[18,45]])shrub(x,z,.85+Math.random()*.35);
function streetlight(x,z){
  const g=new THREE.Group();g.position.set(x,0,z);scene.add(g);
  mountAsset('streetlight.glb',g,{width:1.6,depth:1.6,rotationY:Math.PI});
}
for(let x=-65;x<=65;x+=26){streetlight(x,-16);streetlight(x,24);}
for(let z=-36;z<=42;z+=26){streetlight(-10,z);streetlight(13,z);}

function makeCar(name,color,type='sedan',assetFile='sedan.glb'){
  const g=new THREE.Group();
  const dims=type==='van'?[2.35,4.9,2.2]:type==='hatch'?[2.0,3.8,1.45]:[2.15,4.45,1.55];
  const [width,length,height]=dims;
  g.userData={name,type,width,length,wheels:[],color,speed:0};
  mountAsset(assetFile,g,{width:width*1.22,depth:length*1.08,rotationY:0}).then(model=>{
    if(!model)return;
    model.traverse(node=>{
      if(node.isMesh&&/roda|wheel|pneu|tyre|tire/i.test(node.name))g.userData.wheels.push(node);
    });
  });
  return g;
}
const cars=[];
const marketCar=makeCar('Седан «Вектор»',0x6e8790,'sedan','sedan.glb');marketCar.position.set(28,.15,18);marketCar.rotation.y=-.25;scene.add(marketCar);cars.push(marketCar);
const hatch=makeCar('Хэтчбек «Город»',0xb47c55,'hatch','hatch.glb');hatch.position.set(35,.15,20);hatch.rotation.y=.18;scene.add(hatch);cars.push(hatch);
const van=makeCar('Фургон «Рабочий»',0x7d8d78,'van','truck.glb');van.position.set(25,.15,25);van.rotation.y=.7;scene.add(van);cars.push(van);

const player=new THREE.Group();scene.add(player);
const avatarMat=mat(0xc7d0c8),shirt=mat(0x405d57),pants=mat(0x27343b),skin=mat(0xc99d7d);
const torso=new THREE.Mesh(new THREE.CapsuleGeometry(.32,.72,5,10),shirt);torso.position.y=1.18;torso.castShadow=true;player.add(torso);
const head=new THREE.Mesh(new THREE.SphereGeometry(.27,24,18),skin);head.position.y=1.9;head.castShadow=true;player.add(head);
const legs=[];for(const x of [-.2,.2]){const leg=new THREE.Mesh(new THREE.CapsuleGeometry(.12,.48,4,8),pants);leg.position.set(x,.43,0);leg.castShadow=true;player.add(leg);legs.push(leg);}
const armL=new THREE.Mesh(new THREE.CapsuleGeometry(.095,.5,4,8),avatarMat);armL.position.set(-.48,1.23,0);armL.rotation.z=-.16;armL.castShadow=true;player.add(armL);
const armR=new THREE.Mesh(new THREE.CapsuleGeometry(.095,.5,4,8),avatarMat);armR.position.set(.48,1.23,0);armR.rotation.z=.16;armR.castShadow=true;player.add(armR);
player.position.set(-29,.1,-16);

const markers=[];
function marker(type,x,z,label,color=0xc8ed78){
  const g=new THREE.Group();g.position.set(x,0,z);scene.add(g);
  const tagCanvas=document.createElement('canvas');tagCanvas.width=512;tagCanvas.height=96;const tagCtx=tagCanvas.getContext('2d');tagCtx.fillStyle='rgba(12,21,24,.82)';tagCtx.roundRect(4,4,504,88,22);tagCtx.fill();tagCtx.fillStyle='#f0f4eb';tagCtx.font='700 36px Manrope,Arial';tagCtx.textAlign='center';tagCtx.textBaseline='middle';tagCtx.fillText(label,256,50);const tagTexture=new THREE.CanvasTexture(tagCanvas);tagTexture.colorSpace=THREE.SRGBColorSpace;const tag=new THREE.Sprite(new THREE.SpriteMaterial({map:tagTexture,transparent:true,depthWrite:false}));tag.position.y=3.55;tag.scale.set(6.7,1.25,1);g.add(tag);
  const ring=new THREE.Mesh(new THREE.TorusGeometry(1.55,.055,8,36),new THREE.MeshBasicMaterial({color,transparent:true,opacity:.78}));ring.rotation.x=Math.PI/2;ring.position.y=.12;g.add(ring);
  const beam=new THREE.Mesh(new THREE.CylinderGeometry(.025,.025,2.6,8),new THREE.MeshBasicMaterial({color,transparent:true,opacity:.35}));beam.position.y=1.4;g.add(beam);
  markers.push({type,position:g.position,label});
}
marker('market',28,11,'Осмотреть автомобили');
marker('workshop',-4,-16,'Заехать в автосервис',0xf2a76e);
marker('laptop',-28,-16.8,'Ноутбук автосалона');
marker('junkyard',-34,20,'Поиск на свалке',0xf2a76e);
marker('bus',39,-5,'Автобус до авторынка',0x8bc4e0);
marker('customer',-20,-16,'Покупатель',0xf2a76e);

const keys={};let yaw=0,pitch=.24,locked=false,nearby=null,toastTimer=0,clock=new THREE.Clock(),walkTime=0;
function showToast(message){
  toastEl.textContent=message;toastEl.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>toastEl.classList.remove('show'),2500);
}
function setObjective(text){objectiveEl.textContent=text;}
function updateHud(){
  cashEl.textContent=money(state.cash);
  document.getElementById('reputation').textContent=state.reputation<3?'Новичок':state.reputation<8?'Знаток рынка':'Автоделец';
  if(state.inVehicle&&state.currentVehicle){
    vehicleHud.classList.remove('hidden');
    const speed=Math.round(Math.abs(state.currentVehicle.userData.speed||0)*3.6);
    document.getElementById('speed').textContent=String(speed);
    document.getElementById('condition').textContent=Math.round(state.carCondition)+'%';
    document.getElementById('gear').textContent=speed>2?'D':'N';
  }else vehicleHud.classList.add('hidden');
  if(!state.carOwned&&!state.carSold)setObjective('Найди первый автомобиль на авторынке');
  else if(state.carOwned&&!state.carListed&&state.carCondition<90)setObjective('Восстанови автомобиль в автосервисе');
  else if(state.carOwned&&!state.carListed)setObjective('Припаркуйся у салона и выставь машину на ноутбуке');
  else if(state.carListed&&!state.customerReady)setObjective('Покупатель уже ищет твоё объявление. Подожди немного');
  else if(state.customerReady)setObjective('Поговори с покупателем у входа в салон');
  else if(state.carSold)setObjective('Первая сделка закрыта! Ищи следующую выгодную машину');
}
function modal(title,subtitle,body,actions=[]){
  if(document.pointerLockElement&&document.exitPointerLock)document.exitPointerLock();
  modalRoot.innerHTML='';
  const backdrop=document.createElement('div');backdrop.className='modal-backdrop';
  const panel=document.createElement('section');panel.className='modal';
  panel.innerHTML='<div class="modal-head"><div><div class="eyebrow">ПЕРЕКУП · АВТОИМПЕРИЯ</div><h2>'+title+'</h2></div><button class="close-btn" aria-label="Закрыть">×</button></div><p>'+subtitle+'</p><div class="modal-body">'+body+'</div><div class="modal-actions"></div>';
  backdrop.appendChild(panel);modalRoot.appendChild(backdrop);
  const close=()=>{modalRoot.innerHTML='';};
  panel.querySelector('.close-btn').onclick=close;
  backdrop.addEventListener('mousedown',e=>{if(e.target===backdrop)close();});
  const actionRoot=panel.querySelector('.modal-actions');
  actions.forEach(a=>{const b=document.createElement('button');b.className='btn '+(a.kind||'');b.textContent=a.label;b.disabled=!!a.disabled;b.onclick=()=>a.onClick(close);actionRoot.appendChild(b);});
  return {close,panel};
}
function buyFirstCar(close){
  const purchasePrice=state.sales>0?78000:60000;
  if(state.carOwned||state.cash<purchasePrice){showToast('Не хватает денег или автомобиль уже куплен');return;}
  state.cash-=purchasePrice;state.dealCost=purchasePrice;state.carOwned=true;state.carSold=false;state.carListed=false;state.customerReady=false;state.carPrice=state.sales>0?120000:92000;
  state.carCondition=state.sales>0?58:66;state.engineCondition=state.sales>0?55:72;state.bodyCondition=state.sales>0?60:61;
  marketCar.position.set(28,.15,18);marketCar.rotation.y=-.25;marketCar.visible=true;customer.visible=false;state.currentVehicle=marketCar;
  close();save();updateHud();showToast('Автомобиль куплен за '+money(purchasePrice)+'. Теперь отвези его в сервис.');
}
function openMarket(){
  const available=!state.carOwned;
  const price=state.sales>0?78000:60000;
  const heading=state.sales>0?'ПОВТОРНОЕ ПРЕДЛОЖЕНИЕ':'ПЕРВАЯ НАХОДКА';
  const description=state.sales>0?'Пробег 211 000 км · двигатель требует внимания · есть следы ремонта':'Пробег 184 000 км · двигатель шумит · кузов с царапинами';
  const body='<div class="card-grid">'+
    '<div class="game-card"><div class="eyebrow">'+heading+'</div><h3>Седан «Вектор» · 2012</h3><div class="muted">'+description+'</div><div class="price">'+money(price)+'</div><button id="buy-vector" class="btn" '+(available&&state.cash>=price?'':'disabled')+'>Купить автомобиль</button></div>'+
    '<div class="game-card"><div class="eyebrow">ДРУГОЙ ПРОДАВЕЦ</div><h3>Хэтчбек «Город» · 2015</h3><div class="muted">Пробег 126 000 км · среднее состояние · документы в порядке</div><div class="price">118 000 ₽</div><button class="btn secondary" disabled>Скоро в продаже</button></div>'+
  '</div><div class="notice">Перед покупкой проверяй состояние. Дешёвый автомобиль может потребовать серьёзных вложений — прибыль считается после всех расходов.</div>';
  const m=modal('Авторынок','Продавцы привозят сюда машины с разной историей. Торгуйся и оценивай будущие расходы.',body);
  const button=m.panel.querySelector('#buy-vector');if(button)button.onclick=()=>buyFirstCar(m.close);
}
function openWorkshop(){
  if(!state.carOwned||state.carSold){modal('Автосервис','Пока нечего ремонтировать. Сначала купи автомобиль на авторынке.','<div class="notice">Механик осмотрит машину, проверит двигатель и кузов. Ремонт оплачивается отдельно.</div>');return;}
  const canRepair=state.cash>=10000&&state.carCondition<100;
  const body='<div class="stat-row"><span>Общее состояние</span><strong>'+Math.round(state.carCondition)+'%</strong></div>'+
    '<div class="stat-row"><span>Двигатель</span><strong>'+Math.round(state.engineCondition)+'%</strong></div>'+
    '<div class="stat-row"><span>Кузов</span><strong>'+Math.round(state.bodyCondition)+'%</strong></div>'+
    '<div class="stat-row"><span>Диагностика</span><strong>2 000 ₽</strong></div>'+
    '<div class="stat-row"><span>Комплексный ремонт</span><strong>10 000 ₽</strong></div>'+
    '<div class="notice">После ремонта автомобиль станет привлекательнее для покупателей. Не вкладывай больше, чем сможешь вернуть при продаже.</div>';
  const m=modal('Автосервис «Гараж №1»','Механик посмотрит машину и предложит восстановление.',body,[
    {label:'Диагностика · 2 000 ₽',kind:'secondary',disabled:state.cash<2000,onClick:close=>{state.cash-=2000;state.dealCost+=2000;state.reputation+=0;save();updateHud();close();showToast('Диагностика завершена. Механик выявил износ двигателя и кузова.');}},
    {label:'Комплексный ремонт · 10 000 ₽',disabled:!canRepair,onClick:close=>{
      state.cash-=10000;state.dealCost+=10000;state.engineCondition=98;state.bodyCondition=94;state.carCondition=96;state.carPrice+=20000;save();updateHud();close();showToast('Готово! Машина восстановлена.');}}
  ]);
}
function openLaptop(){
  if(!state.carOwned||state.carSold){modal('Рабочий стол','Твой ноутбук готов к работе. Сначала купи автомобиль, чтобы разместить объявление.','<div class="notice">Здесь будет твоя площадка объявлений. Покупатели будут видеть цену и состояние машины.</div>');return;}
  const listed=state.carListed;
  const body=listed?
    '<div class="game-card"><div class="eyebrow">ОБЪЯВЛЕНИЕ АКТИВНО</div><h3>Седан «Вектор» · 2012</h3><div class="muted">Твоё объявление опубликовано. Покупатель готов к осмотру.</div><div class="price">'+money(state.carPrice)+'</div><div class="stat-row"><span>Состояние</span><strong>'+state.carCondition+'%</strong></div></div>':
    '<div class="game-card"><div class="eyebrow">НОВОЕ ОБЪЯВЛЕНИЕ</div><h3>Седан «Вектор» · 2012</h3><div class="muted">Проверь цену. Размещение стоит 500 ₽. Машина должна быть у автосалона.</div><div style="margin-top:12px"><label class="muted" for="ask-price">Цена продажи, ₽</label><input id="ask-price" class="field" type="number" min="50000" max="160000" value="'+Math.max(70000,state.carPrice)+'"></div><div class="stat-row"><span>Цена размещения</span><strong>500 ₽</strong></div><div class="stat-row"><span>Твоё состояние машины</span><strong>'+Math.round(state.carCondition)+'%</strong></div></div>';
  const m=modal('Ноутбук · AutoMarket','Здесь ты публикуешь объявления и управляешь продажами.',body);
  if(!listed){
    const button=document.createElement('button');button.className='btn';button.textContent='Опубликовать объявление · 500 ₽';m.panel.querySelector('.modal-actions').appendChild(button);
    button.onclick=()=>{
      const price=Number(m.panel.querySelector('#ask-price').value||0);
      if(state.cash<500||price<50000||price>160000){showToast('Проверь цену или баланс');return;}
      if(dist2(player.position,{x:-31,z:-17})>36||dist2(marketCar.position,{x:-31,z:-17})>225){showToast('Припаркуй автомобиль на площадке перед автосалоном и подойди к ноутбуку');return;}
      state.cash-=500;state.dealCost+=500;state.carPrice=Math.round(price);state.carListed=true;state.listingFeePaid=true;state.tutorialStep=4;
      state.customerReady=false;save();updateHud();m.close();showToast('Объявление опубликовано! Покупатель скоро подъедет.');
      setTimeout(()=>{if(state.carListed&&!state.carSold){state.customerReady=true;customer.visible=true;save();updateHud();showToast('Покупатель приехал в автосалон.');}},12000);
    };
  }
}
function openJunkyard(){
  if(state.carOwned&&!state.carSold){modal('Свалка','У тебя уже есть машина. Сначала закончи сделку — затем можно искать следующую.','<div class="notice">На свалке иногда попадаются редкие автомобили, но покупка вслепую рискованна.</div>');return;}
  const m=modal('Свалка','Среди старых машин иногда можно найти выгодный вариант. Поиск стоит 1 500 ₽.','<div class="stat-row"><span>Стоимость поиска</span><strong>1 500 ₽</strong></div><div class="stat-row"><span>Шанс находки</span><strong>Не гарантирован</strong></div><div class="notice">В первой версии поиск даёт случайный бонус или приводит к пустой находке. Система скрытых дефектов появится в следующем обновлении.</div>');
  const b=document.createElement('button');b.className='btn';b.textContent='Осмотреть ряды · 1 500 ₽';m.panel.querySelector('.modal-actions').appendChild(b);
  b.onclick=()=>{if(state.cash<1500){showToast('Не хватает денег');return;}state.cash-=1500;const found=Math.random()>.48;if(found){state.cash+=5500;state.reputation+=1;showToast('Нашёл полезные запчасти. Продал их за 5 500 ₽.');}else showToast('Сегодня ничего интересного. Попробуй позже.');save();updateHud();m.close();};
}
function openBus(){
  const m=modal('Автобусная остановка','Выбери маршрут. Автобус отвезёт тебя к авторынку.', '<div class="game-card"><h3>Маршрут № 7 · Центр — Авторынок</h3><div class="muted">Время в пути: 18 минут · Стоимость проезда: 250 ₽</div><div class="price">250 ₽</div></div>');
  const b=document.createElement('button');b.className='btn';b.textContent='Поехать на авторынок';m.panel.querySelector('.modal-actions').appendChild(b);
  b.onclick=()=>{if(state.cash<250){showToast('Не хватает на проезд');return;}state.cash-=250;player.position.set(39,.1,2);m.close();save();updateHud();showToast('Ты приехал к авторынку.');};
}
const customer=new THREE.Group();scene.add(customer);customer.visible=!!state.customerReady;customer.position.set(-20,.1,-16);
const custBody=new THREE.Mesh(new THREE.CapsuleGeometry(.29,.64,5,10),mat(0x334c61));custBody.position.y=1.15;custBody.castShadow=true;customer.add(custBody);
const custHead=new THREE.Mesh(new THREE.SphereGeometry(.25,20,16),skin);custHead.position.y=1.84;custHead.castShadow=true;customer.add(custHead);
const custLegs=new THREE.Mesh(new THREE.CapsuleGeometry(.13,.5,4,8),mat(0x263039));custLegs.position.y=.43;custLegs.castShadow=true;customer.add(custLegs);
function openCustomer(){
  const base=Math.round(state.carPrice*(state.customerMood?1.02:.91));
  const offer=Math.min(state.carPrice-500,base);
  const body='<div class="game-card"><div class="eyebrow">ПОКУПАТЕЛЬ · ЧАСТНЫЙ КЛИЕНТ</div><h3>«Машина выглядит неплохо. Но есть вопросы по пробегу…»</h3><div class="muted">Покупатель осмотрел кузов и двигатель. Он готов купить машину прямо сейчас.</div><div class="price">Предложение: '+money(offer)+'</div><div class="stat-row"><span>Твоя цена</span><strong>'+money(state.carPrice)+'</strong></div><div class="stat-row"><span>Себестоимость с расходами</span><strong>'+money(state.dealCost)+'</strong></div></div>';
  const m=modal('Торг с покупателем','Не обязательно соглашаться на первое предложение. Можно рискнуть и попросить больше.',body,[
    {label:'Согласиться · '+money(offer),onClick:close=>completeSale(offer,close)},
    {label:'Попросить '+money(state.carPrice-1000),kind:'orange',onClick:close=>{
      const counter=state.carPrice-1000;
      if(counter<=offer+2000){completeSale(counter,close);return;}
      state.customerMood=1;state.customerReady=true;save();close();showToast('Покупатель думает над твоей ценой…');
      setTimeout(()=>{if(state.customerReady&&state.carListed)openCustomerCounter(counter);},3000);
    }},
    {label:'Отказаться',kind:'secondary',onClick:close=>{state.customerReady=false;state.customerMood=1;save();customer.visible=false;close();showToast('Покупатель ушёл. Объявление осталось активно.');}}
  ]);
}
function openCustomerCounter(counter){
  if(!state.customerReady||!state.carListed)return;
  const accepted=Math.random()>.25;
  const body='<div class="game-card"><div class="eyebrow">ПОВТОРНЫЙ ТОРГ</div><h3>'+(accepted?'«Ладно, договорились. Беру.»':'«Это дороговато. Могу добавить немного, но не больше.»')+'</h3><div class="price">'+money(accepted?counter:Math.round(counter*.96))+'</div></div>';
  modal('Ответ покупателя','Торгуйся разумно: покупатель может уйти.',body,[
    {label:'Закрыть сделку',onClick:close=>completeSale(accepted?counter:Math.round(counter*.96),close)},
    {label:'Пока нет',kind:'secondary',onClick:close=>{close();showToast('Покупатель ждёт твоего решения. Нажми E рядом с ним.');}}
  ]);
}
function completeSale(amount,close){
  state.cash+=amount;state.totalProfit+=amount-state.dealCost;state.sales++;state.reputation+=2;state.carSold=true;state.carOwned=false;state.carListed=false;state.customerReady=false;state.currentVehicle=null;state.inVehicle=false;
  marketCar.visible=false;customer.visible=false;close();save();updateHud();showToast('Сделка закрыта! На счет поступило '+money(amount)+'.');
}
function interact(type){
  if(type==='market')openMarket();
  if(type==='workshop')openWorkshop();
  if(type==='laptop')openLaptop();
  if(type==='junkyard')openJunkyard();
  if(type==='bus')openBus();
  if(type==='customer')openCustomer();
}

function enterVehicle(car){
  if(!state.carOwned||state.carSold){showToast('Сначала купи этот автомобиль');return;}
  if(car!==marketCar&&car!==state.currentVehicle)return;
  state.currentVehicle=car;state.inVehicle=true;player.visible=false;car.userData.speed=0;
  showToast('За рулём. W/S — газ и тормоз, A/D — поворот. F — выйти.');
  updateHud();
}
function exitVehicle(){
  const car=state.currentVehicle;if(!car)return;
  const side=new THREE.Vector3(2.2,0,0).applyAxisAngle(new THREE.Vector3(0,1,0),car.rotation.y);
  player.position.set(car.position.x+side.x,.1,car.position.z+side.z);
  player.visible=true;state.inVehicle=false;car.userData.speed=0;updateHud();showToast('Ты вышел из автомобиля.');
}
function playerPosition(){return state.inVehicle&&state.currentVehicle?state.currentVehicle.position:player.position;}
function nearestInteraction(){
  const p=playerPosition();let best=null,bestD=4.8;
  for(const m of markers){
    if(m.type==='customer'&&!state.customerReady)continue;
    if(m.type==='laptop'&&!state.carOwned)continue;
    const d=Math.hypot(p.x-m.position.x,p.z-m.position.z);
    const limit=m.type==='laptop'?5.8:4.8;
    if(d<limit&&d<bestD){best=m;bestD=d;}
  }
  if(state.carOwned&&!state.carSold&&!state.inVehicle){
    const d=Math.hypot(p.x-marketCar.position.x,p.z-marketCar.position.z);
    if(d<4.2&&d<bestD){best={type:'car',label:'Сесть за руль'};bestD=d;}
  }
  return best;
}
function onInteract(){
  if(modalRoot.childElementCount)return;
  const n=nearby;
  if(!n){showToast('Рядом пока нечего делать');return;}
  if(state.inVehicle){if(n.type==='workshop'){interact('workshop');}else showToast('Сначала выйди из автомобиля клавишей F');return;}
  if(n.type==='car'){enterVehicle(marketCar);return;}
  interact(n.type);
}
window.addEventListener('keydown',e=>{
  keys[e.code]=true;
  if(['Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.code))e.preventDefault();
  if(e.code==='KeyE'&&!e.repeat)onInteract();
  if(e.code==='KeyF'&&!e.repeat&&state.inVehicle)exitVehicle();
  if(e.code==='Escape'&&modalRoot.childElementCount)modalRoot.innerHTML='';
});
window.addEventListener('keyup',e=>keys[e.code]=false);
renderer.domElement.addEventListener('click',()=>{if(!locked&&!modalRoot.childElementCount&&renderer.domElement.requestPointerLock){renderer.domElement.requestPointerLock();}});
document.addEventListener('pointerlockchange',()=>{locked=document.pointerLockElement===renderer.domElement;});
document.addEventListener('mousemove',e=>{if(!locked||modalRoot.childElementCount)return;yaw-=e.movementX*.0022;pitch=clamp(pitch+e.movementY*.0015,-.05,.75);});
document.getElementById('sound-toggle').onclick=()=>{state.muted=!state.muted;document.getElementById('sound-toggle').textContent=state.muted?'×':'♫';showToast(state.muted?'Звук выключен':'Звук включён');};

const obstacles=[
  {x:-31,z:-28,w:20,d:13},{x:-4,z:-28,w:18,d:13},{x:31,z:30,w:17,d:12},
  {x:39,z:-5,w:4,d:2},{x:-34,z:34,w:29,d:24}
];
function movePlayer(dt){
  const forward=(keys.KeyW||keys.ArrowUp?1:0)-(keys.KeyS||keys.ArrowDown?1:0);
  const side=(keys.KeyD?1:0)-(keys.KeyA?1:0);
  const len=Math.hypot(forward,side)||1;
  if(!forward&&!side)return;
  const speed=keys.ShiftLeft||keys.ShiftRight?9.5:5.8;
  const angle=yaw;
  const dx=(-Math.sin(angle)*forward+Math.cos(angle)*side)/len;
  const dz=(-Math.cos(angle)*forward-Math.sin(angle)*side)/len;
  const nx=player.position.x+dx*speed*dt,nz=player.position.z+dz*speed*dt;
  if(Math.abs(nx)<82&&Math.abs(nz)<82){
    let blocked=false;
    for(const o of obstacles){if(nx>o.x-o.w/2-1.0&&nx<o.x+o.w/2+1.0&&nz>o.z-o.d/2-1.0&&nz<o.z+o.d/2+1.0)blocked=true;}
    if(!blocked){player.position.x=nx;player.position.z=nz;}
  }
  player.rotation.y=Math.atan2(-dx,-dz);walkTime+=dt*12;
  legs[0].rotation.x=Math.sin(walkTime)*.42;legs[1].rotation.x=-Math.sin(walkTime)*.42;armL.rotation.x=-Math.sin(walkTime)*.3;armR.rotation.x=Math.sin(walkTime)*.3;
}
function moveCar(dt){
  const car=state.currentVehicle;if(!car)return;
  let speed=car.userData.speed||0;
  if(keys.KeyW||keys.ArrowUp)speed+=20*dt;
  if(keys.KeyS||keys.ArrowDown)speed-=27*dt;
  if(!keys.KeyW&&!keys.KeyS&&!keys.ArrowUp&&!keys.ArrowDown)speed*=Math.pow(.985,dt*60);
  speed=clamp(speed,-9,24);
  let steering=(keys.KeyA||keys.ArrowLeft?1:0)-(keys.KeyD||keys.ArrowRight?1:0);
  if(Math.abs(speed)>.4)car.rotation.y+=steering*dt*(1.9*Math.min(1,Math.abs(speed)/7))*(speed>=0?1:-1);
  const vx=-Math.sin(car.rotation.y)*speed*dt,vz=-Math.cos(car.rotation.y)*speed*dt;
  const nx=car.position.x+vx,nz=car.position.z+vz;
  let blocked=Math.abs(nx)>78||Math.abs(nz)>78;
  for(const o of obstacles){if(nx>o.x-o.w/2-1.2&&nx<o.x+o.w/2+1.2&&nz>o.z-o.d/2-1.2&&nz<o.z+o.d/2+1.2)blocked=true;}
  if(blocked){speed*=-.22;state.carCondition=Math.max(15,state.carCondition-.12);}
  else{car.position.x=nx;car.position.z=nz;}
  car.userData.speed=speed;
  car.userData.wheels.forEach(w=>{w.rotation.x+=speed*dt*1.6;});
  if(state.carOwned&&car.position.x<-17&&car.position.x>-45&&car.position.z<-17&&car.position.z>-43){state.tutorialStep=Math.max(state.tutorialStep,3);}
}
function updateCamera(dt){
  const p=playerPosition();const distance=state.inVehicle?9.5:7.8;
  const target=new THREE.Vector3(p.x,p.y+(state.inVehicle?1.6:1.45),p.z);
  const offset=new THREE.Vector3(Math.sin(yaw)*distance*Math.cos(pitch),distance*(.22+pitch),Math.cos(yaw)*distance*Math.cos(pitch));
  const desired=target.clone().add(offset);
  camera.position.lerp(desired,1-Math.pow(.001,dt));camera.lookAt(target);
}

const remotePlayers = new Map();
let networkSocket = null;
let networkPlayerId = null;
let lastNetworkSend = 0;
const networkStatusEl = document.getElementById('network-status');

function setNetworkStatus(message, connected = false) {
  if (!networkStatusEl) return;
  networkStatusEl.textContent = message;
  networkStatusEl.classList.toggle('is-online', connected);
}
function makeRemotePlayer(id) {
  const avatar = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(.32,.72,5,10),mat(0x526d82));
  body.position.y=1.18;body.castShadow=true;avatar.add(body);
  const head = new THREE.Mesh(new THREE.SphereGeometry(.27,20,16),mat(0xc99d7d));
  head.position.y=1.9;head.castShadow=true;avatar.add(head);
  const legs = new THREE.Mesh(new THREE.CapsuleGeometry(.13,.5,4,8),mat(0x28333d));
  legs.position.y=.43;legs.castShadow=true;avatar.add(legs);
  scene.add(avatar);
  const vehicle = makeCar('Автомобиль игрока',0x536d82,'sedan','sedan.glb');
  scene.add(vehicle);
  vehicle.visible=false;
  const remote={id,avatar,vehicle,target:new THREE.Vector3(),carTarget:new THREE.Vector3(),rotation:0,carRotation:0,inVehicle:false,lastSeen:performance.now()};
  remotePlayers.set(id,remote);
  return remote;
}
function applyRemoteState(record) {
  if(!record||!record.id||record.id===networkPlayerId)return;
  const remote=remotePlayers.get(record.id)||makeRemotePlayer(record.id);
  const data=record.state||{};
  remote.target.set(Number(data.x)||0,0,Number(data.z)||0);
  remote.carTarget.set(Number(data.carX)||0,.15,Number(data.carZ)||0);
  remote.rotation=Number(data.rotation)||0;
  remote.carRotation=Number(data.carRotation)||0;
  remote.inVehicle=data.inVehicle===true;
  remote.vehicle.userData.type=data.vehicleModel||'sedan';
  remote.lastSeen=performance.now();
  remote.avatar.visible=!remote.inVehicle;
  remote.vehicle.visible=remote.inVehicle;
}
function applyNetworkSnapshot(records) {
  const seen=new Set();
  for(const record of records||[]){
    if(!record||record.id===networkPlayerId)continue;
    seen.add(record.id);
    applyRemoteState(record);
  }
  for(const [id,remote] of remotePlayers){
    if(!seen.has(id)){
      scene.remove(remote.avatar);
      scene.remove(remote.vehicle);
      remotePlayers.delete(id);
    }
  }
  setNetworkStatus('ОНЛАЙН · '+(remotePlayers.size+1),true);
}
function connectMultiplayer() {
  const scheme=location.protocol==='https:'?'wss:':'ws:';
  setNetworkStatus('ПОДКЛЮЧЕНИЕ…');
  try {
    networkSocket=new WebSocket(scheme+'//'+location.host+'/ws/');
    networkSocket.addEventListener('open',()=>setNetworkStatus('СВЯЗЬ · ОЖИДАНИЕ'));
    networkSocket.addEventListener('message',event=>{
      let message;
      try{message=JSON.parse(event.data);}catch{return;}
      if(message.type==='welcome'){
        networkPlayerId=message.id;
        applyNetworkSnapshot(message.players||[]);
        showToast('Ты в общем мире. Игроков рядом: '+(remotePlayers.size+1));
      }else if(message.type==='snapshot'){
        applyNetworkSnapshot(message.players||[]);
      }else if(message.type==='full'){
        setNetworkStatus('КОМНАТА ЗАПОЛНЕНА');
        showToast('В комнате уже максимальное число игроков.');
      }
    });
    networkSocket.addEventListener('close',()=>setNetworkStatus('НЕТ СВЯЗИ'));
    networkSocket.addEventListener('error',()=>setNetworkStatus('ОШИБКА СВЯЗИ'));
  } catch(error) {
    console.warn('Multiplayer connection failed',error);
    setNetworkStatus('НЕТ СВЯЗИ');
  }
}
function sendNetworkState(now) {
  if(!networkSocket||networkSocket.readyState!==WebSocket.OPEN||now-lastNetworkSend<50)return;
  lastNetworkSend=now;
  const driving=state.inVehicle&&state.currentVehicle;
  const position=driving?state.currentVehicle.position:player.position;
  const payload={
    type:'state',
    state:{
      x:position.x,
      z:position.z,
      rotation:player.rotation.y,
      inVehicle:!!driving,
      carX:driving?state.currentVehicle.position.x:position.x,
      carZ:driving?state.currentVehicle.position.z:position.z,
      carRotation:driving?state.currentVehicle.rotation.y:0,
      vehicleModel:driving?(state.currentVehicle.userData.type==='van'?'truck':state.currentVehicle.userData.type):'sedan'
    }
  };
  networkSocket.send(JSON.stringify(payload));
}
function updateRemotePlayers(dt) {
  const alpha=1-Math.pow(.0005,dt);
  for(const remote of remotePlayers.values()){
    if(remote.inVehicle){
      remote.vehicle.position.lerp(remote.carTarget,alpha);
      remote.vehicle.rotation.y=THREE.MathUtils.damp(remote.vehicle.rotation.y,remote.carRotation,12,dt);
    }else{
      remote.avatar.position.lerp(remote.target,alpha);
      remote.avatar.rotation.y=THREE.MathUtils.damp(remote.avatar.rotation.y,remote.rotation,12,dt);
    }
  }
}

function animate(){
  requestAnimationFrame(animate);const dt=Math.min(clock.getDelta(),.035);
  if(!modalRoot.childElementCount){
    if(state.inVehicle)moveCar(dt);else movePlayer(dt);
    nearby=nearestInteraction();
    if(nearby){promptEl.classList.remove('hidden');promptText.textContent=nearby.label;}else promptEl.classList.add('hidden');
  }else{promptEl.classList.add('hidden');}
  updateRemotePlayers(dt);
  updateCamera(dt);
  sendNetworkState(performance.now());
  renderer.render(scene,camera);
  if(state.inVehicle){const sp=Math.round(Math.abs(state.currentVehicle.userData.speed||0)*3.6);document.getElementById('speed').textContent=String(sp);document.getElementById('condition').textContent=Math.round(state.carCondition)+'%';}
}
window.addEventListener('resize',()=>{camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();renderer.setSize(innerWidth,innerHeight);renderer.setPixelRatio(Math.min(devicePixelRatio,1.7));});

progress.style.width='18%';
Promise.allSettled(pendingAssetLoads).then(()=>{
  progress.style.width='100%';
  setTimeout(()=>{
    loading.classList.add('hidden');hud.classList.remove('hidden');updateHud();connectMultiplayer();animate();
    showToast('Добро пожаловать! Найди авторынок и осмотри первый автомобиль.');
  },350);
});
