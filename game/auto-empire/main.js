import * as THREE from 'three';
import { GLTFLoader } from 'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/meshopt_decoder.module.js';
import { clone as cloneSkeleton } from 'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/utils/SkeletonUtils.js';
import { Sky } from 'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/objects/Sky.js';
import { RoomEnvironment } from 'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/environments/RoomEnvironment.js';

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
const authScreen = document.getElementById('auth-screen');

const STARTING_CASH = 100000;
const gltfLoader = new GLTFLoader();
const dracoLoader = new DRACOLoader();
dracoLoader.setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/');
gltfLoader.setDRACOLoader(dracoLoader);
gltfLoader.setMeshoptDecoder(MeshoptDecoder);
const assetCache = new Map();
const pendingAssetLoads = [];
const chunkedAssets = {
  'vw-golf-r-mk6.glb': 6,
  'bmw-525i-e60.glb': 5,
  'mercedes-e-w212.glb': 10,
  'bmw-m4-g82.glb': 7
};

async function loadAssetScene(file) {
  const assetBase = new URL('./assets/', import.meta.url).href;
  const count = chunkedAssets[file];
  if (!count) {
    const loaded = await gltfLoader.loadAsync(new URL(file, assetBase).href);
    return loaded.scene;
  }
  const stem = file.replace(/\.glb$/i, '');
  const buffers = await Promise.all(Array.from({length:count}, async (_, index) => {
    const partName = stem + '.part' + String(index + 1).padStart(2, '0') + '.glb';
    const response = await fetch(new URL(partName, assetBase), {cache:'force-cache'});
    if (!response.ok) throw new Error('Missing model data part: ' + partName);
    const framed = await response.arrayBuffer();
    if (framed.byteLength <= 12) throw new Error('Empty model data part: ' + partName);
    return framed.slice(12);
  }));
  const total = buffers.reduce((sum, buffer) => sum + buffer.byteLength, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const buffer of buffers) {
    merged.set(new Uint8Array(buffer), offset);
    offset += buffer.byteLength;
  }
  const parsed = await gltfLoader.parseAsync(merged.buffer, assetBase);
  return parsed.scene;
}
function getAsset(file) {
  if (!assetCache.has(file)) assetCache.set(file, loadAssetScene(file));
  return assetCache.get(file).then(model => model.clone(true));
}
function mountAsset(file, parent, options = {}) {
  const task = getAsset(file).then(model => {
    model.rotation.y = options.rotationY || 0;
    const bounds = new THREE.Box3().setFromObject(model);
    const size = bounds.getSize(new THREE.Vector3());
    const center = bounds.getCenter(new THREE.Vector3());
    const targetWidth = options.width || 10;
    const targetDepth = options.depth || 10;
    const scale = Math.min(targetWidth / Math.max(size.x, 0.001), targetDepth / Math.max(size.z, 0.001));
    model.scale.setScalar(scale);
    model.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);
    model.traverse(node => {
      if (node.isMesh) {
        node.castShadow = options.castShadow === true;
        node.receiveShadow = options.receiveShadow === true;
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
  dealCost: 0,
  companyXp: 0,
  companyLevel: 1,
  dealershipLevel: 1,
  ownedCars: [],
  staff: [],
  staffProcurementBudgetPct: 70,
  staffTargetMarginPct: 30,
  staffProcurementRecentModels: [],
  serviceEmployeeSlots: 4,
  serviceToolLevel: 1,
  serviceLiftCount: 1,
  staffAutomation: {procurement:true,service:true,sales:true,logistics:true,finance:true},
  staffAutomationNextAt: {},
  staffLog: [],
  staffInbox: [],
  staffVehicleHistory: [],
  staffRevision: 0,
  scrapyardRevision: 0,
  ownedCarId: 'vw-golf-r-mk6',
  activeInventoryId: null,
  activeVehicleData: null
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
const API_BASE = '/game-api';
const AUTH_KEY = 'auto-empire-session-v1';
let authToken = localStorage.getItem(AUTH_KEY) || '';
let accountProfile = null;
let activeBuyer = null;
let buyerArrivalTimer = 0;
let remoteSaveTimer = 0;
let multiplayerSocket = null;
let multiplayerRetryTimer = 0;
let networkSyncClock = 0;
const remoteActors = new Map();

function savedState(){
  return {
    cash:state.cash,reputation:state.reputation,carOwned:state.carOwned,carSold:state.carSold,
    carListed:state.carListed,carPrice:state.carPrice,carCondition:state.carCondition,
    engineCondition:state.engineCondition,bodyCondition:state.bodyCondition,
    listingFeePaid:state.listingFeePaid,customerReady:state.customerReady,
    customerMood:state.customerMood,sales:state.sales,tutorialStep:state.tutorialStep,
    totalProfit:state.totalProfit,dealCost:state.dealCost,ownedCarId:state.ownedCarId,
    companyXp:state.companyXp,companyLevel:state.companyLevel,dealershipLevel:state.dealershipLevel,
    ownedCars:state.ownedCars,staff:state.staff,
    staffProcurementBudgetPct:state.staffProcurementBudgetPct,
    staffTargetMarginPct:state.staffTargetMarginPct,
    staffProcurementRecentModels:state.staffProcurementRecentModels||[],
    serviceEmployeeSlots:state.serviceEmployeeSlots||4,
    serviceToolLevel:state.serviceToolLevel||1,
    serviceLiftCount:state.serviceLiftCount||1,
    staffAutomation:state.staffAutomation,staffAutomationNextAt:state.staffAutomationNextAt,
    staffLog:state.staffLog,staffInbox:state.staffInbox||[],staffVehicleHistory:state.staffVehicleHistory||[],staffRevision:state.staffRevision||0,
    scrapyardRevision:state.scrapyardRevision||0,
    activeInventoryId:state.activeInventoryId,
    activeVehicleData:state.activeVehicleData
  };
}
function scheduleRemoteSave(data){
  if(!authToken)return;
  clearTimeout(remoteSaveTimer);
  remoteSaveTimer=setTimeout(()=>{
    apiRequest('/state',{method:'POST',body:JSON.stringify({save:data})})
      .catch(error=>console.warn('Server save failed:',error.message));
  },450);
}
function save(){
  const data=savedState();
  try{localStorage.setItem(SAVE_KEY,JSON.stringify(data));}catch(e){console.warn('Save failed',e);}
  scheduleRemoteSave(data);
}
loadSave();

async function apiRequest(path,options={}){
  const {auth=true,...requestOptions}=options;
  const headers=new Headers(requestOptions.headers||{});
  if(requestOptions.body&&!headers.has('Content-Type'))headers.set('Content-Type','application/json');
  if(auth&&authToken)headers.set('Authorization','Bearer '+authToken);
  const response=await fetch(API_BASE+path,{...requestOptions,headers,cache:'no-store'});
  let result={};
  try{result=await response.json();}catch{}
  if(!response.ok)throw new Error(result.error||('Ошибка сервера '+response.status));
  return result;
}
let staffSyncBusy=false;
async function syncStaffOperations(){
  if(!accountProfile||staffSyncBusy)return false;
  staffSyncBusy=true;
  try{
    const knownPending=new Set((state.staffInbox||[]).filter(item=>item.status==='pending').map(item=>item.id));
    const response=await apiRequest('/staff/status');
    const revision=Math.max(0,Number(response.revision)||0);
    if(revision<=Number(state.staffRevision||0))return false;
    const remote=response.save||{};
    state.staffRevision=revision;
    for(const key of ['cash','ownedCars','totalProfit','sales','companyXp','companyLevel','dealershipLevel','staff','staffLog','staffInbox','staffVehicleHistory','staffAutomation','staffAutomationNextAt','staffProcurementBudgetPct','staffTargetMarginPct','staffProcurementRecentModels','serviceEmployeeSlots','serviceToolLevel','serviceLiftCount']){
      if(remote[key]!==undefined)state[key]=remote[key];
    }
    refreshCompanyLevel(false);
    refreshStaffFleetDisplay();
    updateHud();
    const hasNewPending=(state.staffInbox||[]).some(item=>item.status==='pending'&&!knownPending.has(item.id));
    renderSmsPanel(hasNewPending);renderActivityFeed();
    try{localStorage.setItem(SAVE_KEY,JSON.stringify(savedState()));}catch{}
    return true;
  }catch(error){
    console.warn('Staff automation sync failed:',error.message);
    return false;
  }finally{staffSyncBusy=false;}
}
async function setStaffAutomation(department,enabled){
  state.staffAutomation=state.staffAutomation||{procurement:true,service:true,sales:true,logistics:true,finance:true};
  const next={...state.staffAutomation,[department]:!!enabled};
  try{
    const result=await apiRequest('/staff/automation',{method:'POST',body:JSON.stringify({automation:next})});
    state.staffAutomation=result.automation||next;
    state.staffRevision=Math.max(0,Number(result.revision)||state.staffRevision);
    try{localStorage.setItem(SAVE_KEY,JSON.stringify(savedState()));}catch{}
    showToast(departmentName(department)+': '+(enabled?'самостоятельная работа включена':'самостоятельная работа выключена'));
  }catch(error){showToast('Не удалось изменить режим: '+error.message);}
}
async function setStaffPolicy(budgetPct,marginPct){
  try{
    const result=await apiRequest('/staff/policy',{method:'POST',body:JSON.stringify({
      staffProcurementBudgetPct:budgetPct,
      staffTargetMarginPct:marginPct
    })});
    state.staffProcurementBudgetPct=Number(result.policy?.staffProcurementBudgetPct)||70;
    state.staffTargetMarginPct=Number(result.policy?.staffTargetMarginPct)||30;
    state.staffRevision=Math.max(0,Number(result.revision)||state.staffRevision);
    try{localStorage.setItem(SAVE_KEY,JSON.stringify(savedState()));}catch{}
    showToast('Правила закупок и минимальная маржа сохранены.');
  }catch(error){
    showToast('Не удалось сохранить правила персонала: '+error.message);
  }
}

async function purchaseServiceUpgrade(type){
  try{
    const result=await apiRequest('/staff/service-upgrade',{method:'POST',body:JSON.stringify({type})});
    const remote=result.save||{};
    for(const key of ['cash','staffLog','serviceEmployeeSlots','serviceToolLevel','serviceLiftCount']){
      if(remote[key]!==undefined)state[key]=remote[key];
    }
    state.staffRevision=Math.max(0,Number(result.revision)||state.staffRevision);
    refreshServiceFacilityVisuals();
    updateHud();
    try{localStorage.setItem(SAVE_KEY,JSON.stringify(savedState()));}catch{}
    showToast('Автосервис улучшен. Потрачено '+money(result.cost||0)+'.');
  }catch(error){showToast('Не удалось улучшить автосервис: '+error.message);}
}
function setAuthMode(mode){
  document.getElementById('auth-login-form').classList.toggle('hidden',mode!=='login');
  document.getElementById('auth-register-form').classList.toggle('hidden',mode!=='register');
  document.getElementById('auth-login-tab').classList.toggle('active',mode==='login');
  document.getElementById('auth-register-tab').classList.toggle('active',mode==='register');
  document.getElementById('auth-error').textContent='';
}
document.getElementById('auth-login-tab').addEventListener('click',()=>setAuthMode('login'));
document.getElementById('auth-register-tab').addEventListener('click',()=>setAuthMode('register'));

function applyAccountSave(user){
  accountProfile=user;
  state.scrapyardRevision=Math.max(0,Number(user.scrapyardRevision)||0);
  state.staffRevision=Math.max(0,Number(user.staffRevision)||0);
  Object.assign(state,user.save||{});
  state.staffProcurementBudgetPct=clamp(Number(state.staffProcurementBudgetPct)||70,5,100);
  state.staffTargetMarginPct=clamp(Number(state.staffTargetMarginPct)||30,5,150);
  if(!state.staffAutomation)state.staffAutomation={procurement:true,service:true,sales:true,logistics:true,finance:true};
  if(!state.staffAutomationNextAt)state.staffAutomationNextAt={};
  if(!Array.isArray(state.staffLog))state.staffLog=[];
  if(!Array.isArray(state.staffInbox))state.staffInbox=[];
  state.currentVehicle=null;
  state.inVehicle=false;
  state.ownedCars=Array.isArray(state.ownedCars)?state.ownedCars:[];
  state.staff=Array.isArray(state.staff)?state.staff:[];
  normalizeStaffRoster();
  player.visible=true;
  const layout=dealershipLayouts.find(item=>item.slot===Number(user.dealershipSlot))||dealershipLayouts[0];
  yaw=layout.yaw;
  customer.visible=!!state.customerReady;
  refreshCompanyLevel(false);
  applyDealershipLevel(state.dealershipLevel||state.companyLevel||1);
  const level=state.companyLevel||1;
  const entry=dealershipEntryWorld(layout,level);
  player.position.set(entry.x,.1,entry.z);
  customer.position.set(layout.x+7*dealershipGrowth(level).x,.1,entry.z);
  const ownLaptop=markers.find(item=>item.type==='laptop'&&item.slot===layout.slot);
  const ownCustomer=markers.find(item=>item.type==='customer'&&item.slot===layout.slot);
  const desk=dealershipDeskWorld(layout,level);
  if(ownLaptop)ownLaptop.position.set(desk.x,0,desk.z);
  if(ownCustomer)ownCustomer.position.set(layout.x+7*dealershipGrowth(level).x,0,entry.z);
  const savedVehicle=state.activeVehicleData||carCatalogue.find(def=>def.id===state.ownedCarId);
  if(state.carOwned&&savedVehicle){
    marketCar=makeCar({...savedVehicle,id:'active-'+(state.activeInventoryId||savedVehicle.baseId||savedVehicle.id)});
    scene.add(marketCar);
    const parking=garageSlotWorld(0,layout,level);
    marketCar.position.set(parking.x,.15,parking.z);
    state.currentVehicle=marketCar;
  }
  updateDealershipBrand();
  refreshStaffFleetDisplay();
  updateHud();renderSmsPanel();renderActivityFeed();
}
function acceptAccount(payload){
  authToken=payload.token;
  localStorage.setItem(AUTH_KEY,authToken);
  applyAccountSave(payload.user);
  authScreen.classList.add('hidden');
}
async function initializeAccount(){
  if(authToken){
    try{
      const payload=await apiRequest('/auth/me');
      applyAccountSave(payload.user);
      authScreen.classList.add('hidden');
      return;
    }catch(error){
      authToken='';
      localStorage.removeItem(AUTH_KEY);
      console.warn('Saved session is no longer valid:',error.message);
    }
  }
  loading.classList.add('hidden');
  authScreen.classList.remove('hidden');
  await new Promise(resolve=>{
    const errorEl=document.getElementById('auth-error');
    async function submit(form,event,mode){
      event.preventDefault();
      const button=form.querySelector('button[type="submit"]');
      button.disabled=true;
      errorEl.textContent='';
      const fields=Object.fromEntries(new FormData(form).entries());
      const payload=mode==='register'
        ?{username:fields.username,password:fields.password,displayName:fields.displayName,companyName:fields.companyName}
        :{username:fields.username,password:fields.password};
      try{
        const result=await apiRequest(mode==='register'?'/auth/register':'/auth/login',{
          method:'POST',auth:false,body:JSON.stringify(payload)
        });
        acceptAccount(result);
        resolve();
      }catch(error){
        errorEl.textContent=error.message||'Не удалось выполнить вход.';
      }finally{button.disabled=false;}
    }
    const loginForm=document.getElementById('auth-login-form');
    const registerForm=document.getElementById('auth-register-form');
    loginForm.addEventListener('submit',event=>submit(loginForm,event,'login'));
    registerForm.addEventListener('submit',event=>submit(registerForm,event,'register'));
    setAuthMode('login');
  });
}

const scene=new THREE.Scene();
scene.background=new THREE.Color(0x9bbdce);
scene.fog=new THREE.Fog(0x9bbdce,115,285);
const camera=new THREE.PerspectiveCamera(62,innerWidth/innerHeight,.1,520);
const renderer=new THREE.WebGLRenderer({antialias:true,powerPreference:'high-performance'});
const renderScaleCap=innerWidth<800?1.3:1.8;
let renderScale=Math.min(devicePixelRatio||1,renderScaleCap);
renderer.setPixelRatio(renderScale);
renderer.setSize(innerWidth,innerHeight);
renderer.shadowMap.enabled=true;
renderer.shadowMap.type=THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate=false;
let fpsFrames=0,lastFpsSample=performance.now();
function adaptRenderQuality(){
  fpsFrames++;
  const now=performance.now();
  if(now-lastFpsSample<3000)return;
  const fps=fpsFrames*1000/(now-lastFpsSample);
  const target=Math.min(devicePixelRatio||1,renderScaleCap);
  if(fps<35&&renderScale>.9){renderScale=Math.max(.9,renderScale-.1);renderer.setPixelRatio(renderScale);}
  else if(fps>56&&renderScale<target){renderScale=Math.min(target,renderScale+.05);renderer.setPixelRatio(renderScale);}
  fpsFrames=0;lastFpsSample=now;
}
renderer.outputColorSpace=THREE.SRGBColorSpace;
renderer.toneMapping=THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure=1.06;
root.appendChild(renderer.domElement);
const sky=new Sky();
sky.scale.setScalar(450000);
const skyUniforms=sky.material.uniforms;
skyUniforms.turbidity.value=7.2;
skyUniforms.rayleigh.value=1.55;
skyUniforms.mieCoefficient.value=0.0042;
skyUniforms.mieDirectionalG.value=0.82;
skyUniforms.sunPosition.value.set(-0.52,0.80,0.35).normalize();
scene.add(sky);
const environmentGenerator=new THREE.PMREMGenerator(renderer);
const environmentScene=new RoomEnvironment();
scene.environment=environmentGenerator.fromScene(environmentScene,0.04).texture;
scene.environmentIntensity=0.62;
environmentGenerator.dispose();
environmentScene.traverse(node=>{
  if(node.geometry)node.geometry.dispose();
  if(node.material){
    const materials=Array.isArray(node.material)?node.material:[node.material];
    materials.forEach(material=>material.dispose());
  }
});
scene.add(new THREE.HemisphereLight(0xe5f4ff,0x58616a,1.42));
scene.add(new THREE.AmbientLight(0xffffff,0.22));
const sun=new THREE.DirectionalLight(0xffe2bd,2.55);
sun.position.set(-45,70,30);sun.castShadow=true;
sun.shadow.mapSize.set(3072,3072);
sun.shadow.camera.left=-175;sun.shadow.camera.right=175;sun.shadow.camera.top=105;sun.shadow.camera.bottom=-105;
sun.shadow.camera.near=.5;sun.shadow.camera.far=280;
sun.shadow.radius=2.5;
sun.shadow.bias=-.00015;sun.shadow.normalBias=.025;sun.shadow.camera.updateProjectionMatrix();scene.add(sun);
let shadowRefreshClock=0;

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
  texture.anisotropy=Math.min(4,renderer.capabilities.getMaxAnisotropy());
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
function box(parent,x,y,z,w,h,d,material,opts={}){const m=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),material);m.position.set(x,y,z);m.castShadow=opts.cast===true;m.receiveShadow=opts.receive===true;parent.add(m);return m;}
function cylinder(parent,x,y,z,r,h,material,segments=12){const m=new THREE.Mesh(new THREE.CylinderGeometry(r,r,h,segments),material);m.position.set(x,y,z);m.castShadow=false;m.receiveShadow=false;parent.add(m);return m;}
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
  mountAsset(assetFile,g,{width:w,depth:d,rotationY,castShadow:true,receiveShadow:true});
  return g;
}

const ground=box(scene,0,-.55,0,700,1,720,materials.grass,{cast:false,receive:true});
const roadMat=materials.road;
// Удлинённый проспект на 300 метров: две полосы, широкие тротуары и никаких перекрёстков.
box(scene,0,-.015,0,310,.14,15.2,roadMat,{cast:false});
box(scene,0,.045,-9.6,310,.12,4.1,materials.concrete,{cast:false});
box(scene,0,.045,9.6,310,.12,4.1,materials.concrete,{cast:false});
box(scene,0,.12,-7.55,310,.24,.34,materials.white,{cast:false});
box(scene,0,.12,7.55,310,.24,.34,materials.white,{cast:false});
for(let x=-148;x<=148;x+=10){
  box(scene,x,.075,0,4.7,.025,.17,materials.line,{cast:false});
  box(scene,x,.13,-11.72,.16,.12,.16,materials.white,{cast:false});
  box(scene,x,.13,11.72,.16,.12,.16,materials.white,{cast:false});
}
for(let x=-150;x<=150;x+=4){
  box(scene,x,.115,-9.55,.055,.025,3.8,materials.white,{cast:false});
  box(scene,x,.115,9.55,.055,.025,3.8,materials.white,{cast:false});
}
const dealershipLayouts=[
  {slot:1,x:-105,z:-30,side:'north',spawnX:-105,spawnZ:-18.5,yaw:0},
  {slot:2,x:-35,z:-30,side:'north',spawnX:-35,spawnZ:-18.5,yaw:0},
  {slot:3,x:35,z:30,side:'south',spawnX:35,spawnZ:18.5,yaw:Math.PI},
  {slot:4,x:105,z:30,side:'south',spawnX:105,spawnZ:18.5,yaw:Math.PI}
];
const dealershipBuildings=[];
function dealershipFront(layout){return layout.side==='north'?6.65:-6.65;}
function addDealershipFacade(building,layout){
  const dir=layout.side==='north'?1:-1;
  const front=dealershipFront(layout);
  box(building,-5.35,.36,front,8.8,.72,.42,materials.dark);
  box(building,5.35,.36,front,8.8,.72,.42,materials.dark);
  box(building,0,.09,front,2.05,.18,.54,materials.dark);
  box(building,0,3.66,front,19.5,.28,.48,materials.roof);
  for(const x of [-8.7,-4.35,4.35,8.7]){
    box(building,x,2.03,front+dir*.17,.18,2.65,.2,materials.white);
    box(building,x,2.03,front+dir*.3,.095,2.42,.06,materials.dark);
  }
  for(const x of [-6.7,-2.8,2.8,6.7]){
    box(building,x,2.05,front+dir*.12,3.15,2.45,.10,materials.glass,{cast:false});
    box(building,x,3.32,front+dir*.2,3.22,.13,.18,materials.white);
    box(building,x,.8,front+dir*.2,3.22,.13,.18,materials.white);
  }
  // The door is swung open; the centre remains a walkable portal.
  const door=new THREE.Group();
  door.position.set(.92,0,front+dir*.43);
  box(door,-.78,1.88,0,1.55,2.56,.075,materials.glass,{cast:false});
  box(door,-.12,1.9,-.055,.035,.16,.035,materials.yellow,{cast:false});
  door.rotation.y=dir*.86;
  building.add(door);
  for(const x of [-1.12,1.12]){
    box(building,x,1.9,front+dir*.44,.12,3.0,.22,materials.dark);
    box(building,x,3.42,front+dir*.44,.16,.16,.3,materials.lime,{cast:false});
  }
  box(building,0,3.58,front+dir*.44,20,.16,.72,materials.roof);
  box(building,0,3.96,front+dir*1.03,17,.22,2.25,materials.dark);
  box(building,0,4.12,front+dir*1.04,16.3,.09,1.95,materials.lime,{cast:false});
  const brand=sign(building,'АВТОСАЛОН',0,4.72,front+dir*1.05,12.7,1.05,'#172326','#d8f09c');
  brand.material.depthWrite=false;brand.userData.companySign=true;
  for(const x of [-9.1,9.1]){
    box(building,x,2.1,front+dir*.58,.35,3.6,.9,materials.roof);
    const lamp=new THREE.Mesh(new THREE.SphereGeometry(.11,12,8),new THREE.MeshBasicMaterial({color:0xe8f5be}));
    lamp.position.set(x,3.95,front+dir*1.2);building.add(lamp);
  }
  box(building,0,3.2,front+dir*1.5,20,.16,2.8,materials.roof);
  for(const x of [-8.8,8.8])box(building,x,1.75,front+dir*2.7,.22,3.5,.22,materials.dark);
  const desk=new THREE.Group();
  desk.position.set(3.2,0,front-dir*2.9);
  box(desk,0,.9,0,2.3,.16,1.05,materials.wood);
  for(const dx of [-1,1])for(const dz of [-.38,.38])box(desk,dx,.45,dz,.12,.9,.12,materials.dark);
  box(desk,0,1.11,-.12,1.02,.08,.72,materials.dark);
  box(desk,0,1.49,-.43,.97,.68,.13,materials.dark);
  box(desk,0,1.5,-.35,.85,.53,.025,materials.glass,{cast:false});
  box(desk,0,1.17,-.12,.77,.025,.39,materials.lime,{cast:false});
  building.add(desk);
  building.userData.desk=desk;
  building.userData.front=front;
  building.userData.dir=dir;
}
function addDealershipInterior(building,layout){
  const dir=layout.side==='north'?1:-1;
  const floor=box(building,0,.035,0,18.6,.07,11.5,materials.concrete,{cast:false});
  floor.receiveShadow=true;
  box(building,0,5.62,-dir*5.78,18.8,.3,.28,materials.roof,{cast:true});
  box(building,0,2.65,-dir*5.72,18.6,5.2,.28,materials.dark,{cast:true});
  box(building,0,2.65,-dir*5.55,17.9,4.95,.05,materials.concrete,{cast:false});
  // Panoramic side glazing and slim dark structural mullions.
  for(const side of [-1,1]){
    box(building,side*9.24,2.65,0,.14,5.2,10.95,materials.glass,{cast:false});
    for(const z of [-4.6,-1.55,1.55,4.6]){
      box(building,side*9.31,2.72,z,.18,5.05,.12,materials.dark,{cast:true});
    }
    box(building,side*9.22,.42,0,.32,.16,11.2,materials.dark,{cast:false});
  }
  // Clean modern showroom floor details.
  box(building,-4.2,.235,-dir*.65,7.2,.035,5.4,mat(0x777f7e,.42,.18),{cast:false});
  for(const x of [-7.8,-5.7,-3.6,-1.5,1.5,3.6,5.7,7.8]){
    box(building,x,.245,-dir*5.32,.035,.02,.72,materials.white,{cast:false});
  }
  // Rear feature wall with illuminated horizontal trim.
  box(building,0,4.55,-dir*5.36,12,.12,.08,materials.lime,{cast:false});
  box(building,0,3.5,-dir*5.35,8.4,.08,.08,materials.dark,{cast:false});
  for(const x of [-6.5,6.5]){
    box(building,x,2.1,-dir*5.34,2.0,2.35,.07,materials.glass,{cast:false});
    box(building,x,3.31,-dir*5.3,2.05,.08,.1,materials.white,{cast:false});
  }
  // Reception/lounge furniture and ceiling light strips.
  for(const x of [-6.3,-4.2]){
    box(building,x,.62,-dir*2.8,1.7,.58,.82,materials.dark,{cast:false});
    box(building,x,.94,-dir*2.8,1.55,.12,.7,materials.yellow,{cast:false});
  }
  box(building,-5.25,.22,-dir*1.55,4.4,.08,.8,materials.wood,{cast:false});
  const lightMat=new THREE.MeshBasicMaterial({color:0xeaf3d9});
  for(const x of [-5.8,-1.9,1.9,5.8]){
    box(building,x,5.39,0,.12,.025,7.6,lightMat,{cast:false});
  }
  // Subtle plant accents at the two glazed corners.
  for(const x of [-8.0,8.0]){
    cylinder(building,x,.42,-dir*4.4,.38,.72,materials.dark,12);
    const plant=new THREE.Mesh(new THREE.IcosahedronGeometry(.55,1),mat(0x557252,.9));
    plant.position.set(x,1.05,-dir*4.4);plant.scale.set(.85,1.25,.85);plant.castShadow=true;building.add(plant);
  }
}
function makeDealership(layout){
  const building=new THREE.Group();building.position.set(layout.x,0,layout.z);scene.add(building);
  addDealershipInterior(building,layout);
  addDealershipFacade(building,layout);
  building.traverse(node=>{if(node.isMesh){node.castShadow=node.castShadow||!node.material?.transparent;node.receiveShadow=false;}});
  building.userData.layout=layout;
  const dir=layout.side==='north'?1:-1;
  const apronZ=layout.z-dir*10.8;
  box(scene,layout.x,.02,apronZ,24,.16,10.6,materials.concrete,{cast:false});
  for(const dx of [-8,-2,4,10]){
    box(scene,layout.x+dx,.12,apronZ,.09,.035,8.0,materials.white,{cast:false});
    box(scene,layout.x+dx+3.1,.12,apronZ,.09,.035,8.0,materials.white,{cast:false});
  }
  const upgrades=new THREE.Group();building.add(upgrades);building.userData.upgradeGroup=upgrades;
  const parking=new THREE.Group();building.add(parking);building.userData.parkingGroup=parking;
  building.userData.level=0;building.userData.parkingBuilt=0;
  dealershipBuildings.push(building);
  return building;
}
for(const layout of dealershipLayouts)makeDealership(layout);

function addFacilitySign(group,text){
  sign(group,text,0,4.6,6.25,13,1.0,'#1a282b','#c8ed78');
}
function serviceSlotIndex(value,limit){
  if(value===null||value===undefined||value==='')return null;
  const slot=Number(value);
  return Number.isInteger(slot)&&slot>=0&&slot<limit?slot:null;
}
function serviceLiftWorld(site,slot){
  const index=clamp(Number(slot)||0,0,9);
  const column=index%5;
  const row=Math.floor(index/5);
  return {x:site.x+(column-2)*5.7,z:site.bay.z+site.side*row*6.4};
}
const SERVICE_ACCESS_ROAD_OFFSET=24.5;
function serviceQueueWorld(site,slot){
  const outside=site.x<0?-1:1;
  const index=clamp(Number(slot)||0,0,9);
  return {
    x:site.x+outside*(SERVICE_ACCESS_ROAD_OFFSET+12.5),
    z:site.bay.z-site.side*(6.4+index*7.0)
  };
}
function buildServiceAccessRoad(site,layout){
  const outside=site.x<0?-1:1;
  const roadX=site.x+outside*SERVICE_ACCESS_ROAD_OFFSET;
  const dir=layout.side==='north'?1:-1;
  const scale=dealershipGrowth(100);
  const lastParkingRow=garageGrid(100).rows-1;
  const lastAisleZ=layout.z+(-dealershipFront(layout)-dir*7.9)*scale.z-
    dir*lastParkingRow*12.5*scale.z;
  const startZ=lastAisleZ-dir*9;
  const endZ=site.bay.z+site.side*9.5;
  const minZ=Math.min(startZ,endZ),maxZ=Math.max(startZ,endZ);
  const run=maxZ-minZ,midZ=(minZ+maxZ)/2;

  // Asphalt carriageway, edge lines, dashed centre line and raised kerbs.
  box(scene,roadX,.02,midZ,8.2,.14,run,materials.road,{cast:false});
  for(const side of [-1,1]){
    box(scene,roadX+side*3.82,.12,midZ,.14,.025,run,materials.white,{cast:false});
    box(scene,roadX+side*4.25,.12,midZ,.24,.20,run,materials.white,{cast:false});
    const sidewalkX=roadX+side*5.55;
    box(scene,sidewalkX,.09,midZ,2.05,.16,run,materials.concrete,{cast:false});
    for(let z=minZ+3;z<maxZ-2;z+=6.5){
      box(scene,sidewalkX,.18,z,1.95,.018,.07,materials.white,{cast:false});
    }
  }
  for(let z=minZ+4;z<maxZ-3;z+=9){
    box(scene,roadX,.12,z,.15,.025,3.2,materials.line,{cast:false});
  }

  // Zebra crossing and a stop bar at the boulevard-side entrance.
  const crossingZ=endZ-site.side*4.0;
  for(let stripe=-3;stripe<=3;stripe++){
    box(scene,roadX+stripe*1.0,.13,crossingZ,.48,.025,1.8,materials.white,{cast:false});
  }
  box(scene,roadX,.13,endZ-site.side*1.4,7.8,.025,.18,materials.yellow,{cast:false});

  // Service direction sign above the outer sidewalk.
  sign(scene,'АВТОСЕРВИС',roadX+outside*6.7,2.35,midZ,7.2,.72,'#172326','#d8f09c');
  site.serviceRoadX=roadX;
  site.serviceRoadStartZ=startZ;
  site.serviceRoadEndZ=endZ;
}
const serviceBuildings=[];
const serviceSites=[];
for(const layout of dealershipLayouts){
  // Each company gets a service centre directly opposite its showroom, across the boulevard.
  const side=layout.side==='north'?1:-1;
  const site={slot:layout.slot,x:layout.x,z:side*21.2,side,bay:{x:layout.x,z:side*12.4}};
  const building=makeBuilding(site.x,site.z,34,18,6.2,0x89958d,0x46545b,'АВТОСЕРВИС','workshop.glb',side>0?Math.PI:0);
  addFacilitySign(building,'АВТОСЕРВИС · '+layout.slot);
  const bayPads=[];
  for(let bayIndex=0;bayIndex<10;bayIndex++){
    const pad=new THREE.Group();
    const bayPos=serviceLiftWorld(site,bayIndex);
    pad.position.set(bayPos.x,0,bayPos.z);
    box(pad,0,.08,0,4.9,.16,6.0,materials.dark,{cast:false});
    box(pad,-2.25,.18,0,.18,.2,5.4,materials.white,{cast:false});
    box(pad,2.25,.18,0,.18,.2,5.4,materials.white,{cast:false});
    for(const z of [-1.9,1.9]){
      box(pad,-2.05,.72,z,.16,1.15,.16,materials.roof);
      box(pad,2.05,.72,z,.16,1.15,.16,materials.roof);
    }
    const label=sign(pad,'ПОДЪЁМНИК '+(bayIndex+1),0,.38,-2.7,2.6,.38,'#172326','#c8ed78');
    label.material.depthWrite=false;
    pad.visible=bayIndex<(Number(state.serviceLiftCount)||1);
    scene.add(pad);
    bayPads.push(pad);
  }
  site.bayPads=bayPads;
  for(let queueIndex=0;queueIndex<10;queueIndex++){
    const queuePos=serviceQueueWorld(site,queueIndex);
    box(scene,queuePos.x,.025,queuePos.z,5.2,.07,5.8,materials.concrete,{cast:false});
    box(scene,queuePos.x-2.55,.09,queuePos.z,.07,.035,5.4,materials.white,{cast:false});
    box(scene,queuePos.x+2.55,.09,queuePos.z,.07,.035,6.2,materials.white,{cast:false});
  }
  buildServiceAccessRoad(site,layout);
  serviceBuildings.push(building);serviceSites.push(site);
}
const auctionBuilding=makeBuilding(153,78,18,13,5.8,0x8795a0,0x36434d,'АУКЦИОН','market.glb',0);
addFacilitySign(auctionBuilding,'АУКЦИОН');
const marketHalls=[
  {x:-108,z:78,category:'Эконом',title:'АВТОРЫНОК ЭКОНОМ · 1'},
  {x:-36,z:78,category:'Эконом',title:'АВТОРЫНОК ЭКОНОМ · 2'},
  {x:36,z:78,category:'Бизнес',title:'АВТОРЫНОК БИЗНЕС · 1'},
  {x:108,z:78,category:'Бизнес',title:'АВТОРЫНОК БИЗНЕС · 2'}
];
const marketBuildings=[];
function addMarketHallFacade(building,hall,index){
  const accent=hall.category==='Эконом'?materials.lime:materials.yellow;
  box(building,0,.38,6.18,22.6,.68,.5,materials.dark);
  box(building,0,3.62,6.22,22.8,.24,.5,materials.roof);
  box(building,0,4.02,6.32,21.8,.16,.28,accent);
  for(const x of [-10.2,-5.1,0,5.1,10.2])box(building,x,2.0,6.35,.17,2.75,.28,materials.white);
  for(const x of [-7.65,-2.55,2.55,7.65]){
    box(building,x,2.0,6.28,4.65,2.25,.12,materials.glass,{cast:false});
    box(building,x,3.17,6.36,4.7,.12,.16,materials.white);
    box(building,x,.83,6.36,4.7,.12,.16,materials.white);
  }
  box(building,0,3.52,6.62,5.8,.22,.35,materials.dark);
  sign(building,hall.category.toUpperCase()+' · ПЛОЩАДКА '+(index+1),0,4.43,6.7,17,.75,'#172326',hall.category==='Эконом'?'#c8ed78':'#e3bd75');
  for(const x of [-10.8,10.8]){
    const lamp=new THREE.Mesh(new THREE.SphereGeometry(.12,8,6),new THREE.MeshBasicMaterial({color:0xffe6bc}));
    lamp.position.set(x,4.05,6.8);building.add(lamp);
  }
}
for(const [index,hall] of marketHalls.entries()){
  const building=makeBuilding(hall.x,hall.z,23,12,5.8,0xb7a17b,0x5b5144,hall.title,'market.glb',0);
  addFacilitySign(building,hall.title);
  addMarketHallFacade(building,hall,index);
  box(scene,hall.x,.025,hall.z+15,35,.16,17,materials.concrete,{cast:false});
  for(const dx of [-14,-7,0,7,14]){
    box(scene,hall.x+dx,.12,hall.z+15,.08,.035,13,materials.white,{cast:false});
    box(scene,hall.x+dx+2.25,.12,hall.z+15,.08,.035,13,materials.white,{cast:false});
  }
  marketBuildings.push(building);
}
const junk=new THREE.Group();junk.position.set(0,0,130);scene.add(junk);
mountAsset('scrapyard.glb',junk,{width:30,depth:25,rotationY:0});
sign(junk,'ПРИЁМКА АВТО · ТОРГИ',0,4.7,-8.4,12,.9,'#172326','#e5f1c8');

function tree(x,z,s=1){
  const g=new THREE.Group();g.position.set(x,0,z);scene.add(g);
  mountAsset('tree.glb',g,{width:4.5*s,depth:4.5*s,rotationY:Math.random()*Math.PI*2});
}
function shrub(x,z,s=1){
  const g=new THREE.Group();g.position.set(x,0,z);scene.add(g);
  mountAsset('shrubs.glb',g,{width:3.2*s,depth:2.3*s,rotationY:Math.random()*Math.PI*2});
}
for(const [x,z] of [[-160,-65],[-160,-8],[-160,48],[-145,143],[-100,145],[-50,145],[0,145],[50,145],[100,145],[145,143],[160,48],[160,-8],[160,-65],[-145,-78],[-75,-78],[0,-78],[75,-78],[145,-78]])tree(x,z,.85+Math.random()*.35);
for(const [x,z] of [[-140,-24],[-70,-24],[0,-24],[70,-24],[140,-24],[-140,24],[-70,24],[0,24],[70,24],[140,24],[-140,60],[-70,60],[0,60],[70,60],[140,60]])shrub(x,z,.85+Math.random()*.35);
function streetlight(x,z){
  const g=new THREE.Group();g.position.set(x,0,z);scene.add(g);
  mountAsset('streetlight.glb',g,{width:1.75,depth:1.75,rotationY:z<0?Math.PI:0});
  const bulb=new THREE.Mesh(new THREE.SphereGeometry(.14,8,6),new THREE.MeshBasicMaterial({color:0xffe6bc}));
  bulb.position.set(0,5.6,0);g.add(bulb);
}
for(let x=-142;x<=142;x+=24){streetlight(x,-12.1);streetlight(x,12.1);}

function dealershipGrowth(level){
  const n=Math.max(1,Math.min(100,Math.floor(Number(level)||1)));
  return {x:1+(n-1)*.01,y:1+(n-1)*.0065,z:1+(n-1)*.012};
}
function garageGrid(level){
  const n=Math.max(1,Math.min(100,Math.floor(Number(level)||1)));
  return {columns:10,rows:Math.ceil(n/10)};
}
function garageSlotColumn(index){
  const order=[4,5,3,6,2,7,1,8,0,9];
  return order[Math.max(0,Number(index)||0)%10];
}
function garageSlotLocal(index,layout,level){
  const {columns}=garageGrid(level);
  const row=Math.floor(index/columns),column=garageSlotColumn(index);
  const dir=layout.side==='north'?1:-1;
  return {x:(column-(columns-1)/2)*3.55,z:-dealershipFront(layout)-dir*(9.6+row*12.5+3.55)};
}
function garagePadWidth(level){
  const n=Math.max(1,Math.min(100,Math.floor(Number(level)||1)));
  const columns=Array.from({length:n},(_,i)=>garageSlotColumn(i));
  const reach=Math.max(...columns.map(column=>Math.abs((column-4.5)*3.55)));
  return reach*2+2.2;
}
function garageSlotWorld(index,layout,level){
  const scale=dealershipGrowth(level);
  const p=garageSlotLocal(index,layout,level);
  return {x:layout.x+p.x*scale.x,z:layout.z+p.z*scale.z};
}
function dealershipEntryWorld(layout,level){
  const scale=dealershipGrowth(level),dir=layout.side==='north'?1:-1;
  return {x:layout.x,z:layout.z+dir*(6.65+4.85)*scale.z};
}
function dealershipDeskWorld(layout,level){
  const scale=dealershipGrowth(level),dir=layout.side==='north'?1:-1;
  return {x:layout.x+3.2*scale.x,z:layout.z+dir*3.75*scale.z};
}
function clearGeneratedGroup(group){
  while(group.children.length){
    const child=group.children[group.children.length-1];
    group.remove(child);
    child.traverse?.(node=>{if(node.geometry)node.geometry.dispose();});
    if(child.geometry)child.geometry.dispose();
  }
}
function buildDealershipParking(group,layout,level){
  const {columns,rows}=garageGrid(level);
  const dir=layout.side==='north'?1:-1;
  const front=dealershipFront(layout);
  const bayWidth=3.55,bayDepth=12.5;
  const padWidth=garagePadWidth(level),padDepth=rows*bayDepth+1.4;
  const firstCenter=-front-dir*(9.6+3.55);
  const padCenter=firstCenter-dir*(rows-1)*bayDepth/2;
  box(group,0,.025,padCenter,padWidth,.16,padDepth,materials.concrete,{cast:false});
  // Broad driveway connects the showroom doors to the growing parking field.
  box(group,0,.018,-front-dir*7.9,padWidth*.58,.12,4.2,materials.concrete,{cast:false});
  const vertices=[];
  const addLine=(x1,z1,x2,z2)=>{
    vertices.push(x1,.13,z1,x2,.13,z2);
  };
  for(let i=0;i<level;i++){
    const p=garageSlotLocal(i,layout,level);
    const half=bayWidth/2-.16;
    const z1=p.z-dir*3.15,z2=p.z+dir*3.15;
    addLine(p.x-half,z1,p.x-half,z2);
    addLine(p.x+half,z1,p.x+half,z2);
    addLine(p.x-half,z2,p.x+half,z2);
  }
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));
  const markings=new THREE.LineSegments(geometry,new THREE.LineBasicMaterial({color:0xf0f0dc,transparent:true,opacity:.9}));
  group.add(markings);
  // One numbered wheel-stop block for every earned garage bay.
  const stopGeometry=new THREE.BoxGeometry(2.5,.13,.18);
  const stopMaterial=materials.dark;
  const stops=new THREE.InstancedMesh(stopGeometry,stopMaterial,level);
  const dummy=new THREE.Object3D();
  for(let i=0;i<level;i++){
    const p=garageSlotLocal(i,layout,level);
    dummy.position.set(p.x,.17,p.z-dir*2.92);
    dummy.updateMatrix();
    stops.setMatrixAt(i,dummy.matrix);
  }
  stops.instanceMatrix.needsUpdate=true;
  group.add(stops);
}
function applyDealershipLevel(level){
  const normalized=Math.max(1,Math.min(100,Math.floor(Number(level)||1)));
  const slot=Number(accountProfile?.dealershipSlot)||1;
  const building=dealershipBuildings.find(item=>item.userData.layout.slot===slot);
  if(!building)return;
  if(building.userData.level===normalized&&building.userData.parkingBuilt===normalized)return;
  const layout=building.userData.layout;
  const dir=layout.side==='north'?1:-1;
  const front=dealershipFront(layout);
  const scale=dealershipGrowth(normalized);
  building.scale.set(scale.x,scale.y,scale.z);
  const upgradeGroup=building.userData.upgradeGroup;
  const parkingGroup=building.userData.parkingGroup;
  clearGeneratedGroup(upgradeGroup);
  clearGeneratedGroup(parkingGroup);
  const accent=normalized>=50?0xd9edff:normalized>=20?0xc8ed78:0xd5a64f;
  const accentMat=mat(accent,.38,.42);
  // Every single level changes the building's scale, facade trim and outdoor grounds.
  const facadeWidth=18.5+Math.min(99,normalized-1)*.12;
  box(upgradeGroup,0,3.83,front+dir*.2,facadeWidth,.13,.3,accentMat,{cast:false});
  for(const x of [-8.7,8.7]){
    box(upgradeGroup,x,2.1,front+dir*.32,.2,3.2,.22,materials.dark);
    const light=new THREE.Mesh(new THREE.SphereGeometry(.12,8,6),new THREE.MeshBasicMaterial({color:accent}));
    light.position.set(x,3.82,front+dir*.48);upgradeGroup.add(light);
  }
  // Every tenth level adds a complete enclosed showroom floor, not a floating slab.
  const extraFloors=Math.floor(normalized/10);
  for(let floor=0;floor<extraFloors;floor++){
    const y=6.08+floor*3.35;
    const floorHeight=2.78;
    const frontGlassZ=front+dir*6.02;
    const rearWallZ=-dir*5.72;
    box(upgradeGroup,0,y,0,19.1,.2,12.0,materials.roof,{cast:true});
    box(upgradeGroup,0,y+floorHeight/2,rearWallZ,18.55,floorHeight,.22,materials.dark,{cast:true});
    box(upgradeGroup,0,y+floorHeight/2,rearWallZ+dir*.14,17.9,floorHeight-.16,.045,materials.glass,{cast:false});
    box(upgradeGroup,0,y+floorHeight/2,frontGlassZ,18.25,floorHeight,.13,materials.glass,{cast:false});
    for(const x of [-9.0,-4.5,0,4.5,9.0]){
      box(upgradeGroup,x,y+floorHeight/2,frontGlassZ+dir*.08,.13,floorHeight+.1,.18,materials.white,{cast:true});
    }
    for(const side of [-1,1]){
      box(upgradeGroup,side*9.34,y+floorHeight/2,0,.13,floorHeight,11.55,materials.glass,{cast:false});
      for(const z of [-4.6,-1.55,1.55,4.6]){
        box(upgradeGroup,side*9.42,y+floorHeight/2,z,.17,floorHeight+.06,.12,materials.dark,{cast:true});
      }
    }
    // A real roof/canopy closes each completed storey.
    box(upgradeGroup,0,y+floorHeight+.12,0,19.35,.2,12.2,materials.roof,{cast:true});
    box(upgradeGroup,0,y+floorHeight+.26,frontGlassZ,18.8,.12,.28,accentMat,{cast:false});
    for(const x of [-7.2,7.2]){
      box(upgradeGroup,x,y+floorHeight+.22,frontGlassZ+dir*.16,.18,.12,.26,materials.dark,{cast:false});
    }
  }
  // Milestone floors 10, 20, ... 100 add architectural accents without a duplicate floating deck.
  const milestoneCount=Math.floor(normalized/10);
  if(milestoneCount>=1){
    box(upgradeGroup,0,3.98,front+dir*.52,18.9,.1,.22,accentMat,{cast:false});
  }
  if(milestoneCount>=2){
    for(const x of [-9.7,9.7]){
      box(upgradeGroup,x,2.25,front+dir*7.25,.25,4.5,.25,materials.dark);
      box(upgradeGroup,x,4.65,front+dir*7.3,.45,.12,.45,accentMat,{cast:false});
    }
  }
  if(milestoneCount>=3){
    box(upgradeGroup,0,6.0,front+dir*8.3,22,.18,4.2,materials.roof);
    for(const x of [-10.2,10.2])box(upgradeGroup,x,3.0,front+dir*8.3,.2,6,.2,materials.glass,{cast:false});
  }
  if(milestoneCount>=4){
    sign(upgradeGroup,'VIP LOUNGE',0,7.0,front+dir*8.5,8,.6,'#172326','#f2e3b2');
  }
  if(milestoneCount>=5){
    for(const x of [-11,11])cylinder(upgradeGroup,x,3.1,front+dir*8.8,.25,6.2,accentMat,16);
  }
  if(milestoneCount>=6){
    box(upgradeGroup,0,7.7,front+dir*8.5,23,.18,.32,accentMat,{cast:false});
  }
  if(milestoneCount>=7){
    for(const x of [-10,-5,0,5,10])box(upgradeGroup,x,8.0,front+dir*6.2,.12,1.6,.16,materials.white);
  }
  if(milestoneCount>=8){
    box(upgradeGroup,0,9.1,front+dir*8.6,24,.24,.42,materials.dark);
    sign(upgradeGroup,'AUTOMOTIVE GROUP',0,9.75,front+dir*8.7,12,.58,'#101d22','#d8f09c');
  }
  if(milestoneCount>=9){
    for(const x of [-12,12])cylinder(upgradeGroup,x,4.5,front+dir*9.8,.2,9,accentMat,16);
  }
  if(milestoneCount>=10){
    box(upgradeGroup,0,10.5,front+dir*10.0,28,.26,.5,materials.dark);
    sign(upgradeGroup,'DFA · AURA FLAGSHIP',0,11.25,front+dir*10.1,15,.7,'#101d22','#e5f1c8');
  }
  buildDealershipParking(parkingGroup,layout,normalized);
  const oldLevel=Number(building.userData.level)||1;
  building.userData.level=normalized;
  building.userData.parkingBuilt=normalized;
  const entry=dealershipEntryWorld(layout,normalized);
  const desk=dealershipDeskWorld(layout,normalized);
  const laptopMarker=markers.find(item=>item.type==='laptop'&&item.slot===slot);
  const customerMarker=markers.find(item=>item.type==='customer'&&item.slot===slot);
  if(laptopMarker)laptopMarker.position.set(desk.x,0,desk.z);
  if(customerMarker)customerMarker.position.set(layout.x+7*scale.x,0,entry.z);
  const oldEntry=dealershipEntryWorld(layout,oldLevel);
  if(!state.inVehicle&&Math.hypot(player.position.x-oldEntry.x,player.position.z-oldEntry.z)<18){
    player.position.set(entry.x,.1,entry.z);
  }
  if(state.carOwned&&!state.inVehicle&&state.currentVehicle){
    const firstBay=garageSlotWorld(0,layout,normalized);
    state.currentVehicle.position.set(firstBay.x,.15,firstBay.z);
  }
  refreshDealershipObstacles();
}
function updateDealershipBrand(){
  const slot=Number(accountProfile?.dealershipSlot)||1;
  const building=dealershipBuildings.find(item=>item.userData.layout.slot===slot);
  if(!building)return;
  const canvas=document.createElement('canvas');canvas.width=768;canvas.height=160;
  const ctx=canvas.getContext('2d');ctx.fillStyle='#172326';ctx.fillRect(0,0,768,160);
  ctx.textAlign='center';ctx.textBaseline='middle';
  ctx.fillStyle='#c8ed78';ctx.font='800 30px Manrope,Arial';
  ctx.fillText(String(accountProfile?.companyTag||'AUTO').slice(0,18),384,35);
  ctx.fillStyle='#f1f5e9';ctx.font='900 60px Manrope,Arial';
  ctx.fillText(String(accountProfile?.companyName||'АВТОСАЛОН').slice(0,22),384,105);
  const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;
  const panel=building.children.find(child=>child.userData&&child.userData.companySign);
  if(panel){panel.material.map.dispose();panel.material.map=texture;panel.material.needsUpdate=true;}
  else{
    const signMesh=sign(building,String(accountProfile?.companyName||'АВТОСАЛОН').slice(0,22),0,4.72,building.userData.front+(building.userData.dir*1.05),13.5,1.05,'#172326','#d8f09c');
    signMesh.userData.companySign=true;
  }
}
const carCatalogue = [
  {id:'vw-golf-r-mk6',category:'Эконом',name:'Volkswagen Golf R',year:'2011 · Mk6',body:'Хэтчбек · 4Motion',mileage:'186 000 км',price:60000,resale:92000,condition:66,engine:72,bodyCondition:61,asset:'vw-golf-r-mk6.glb',rotationY:Math.PI,width:2.02,length:4.21,x:24,z:49.5},
  {id:'volkswagen-passat-b55',category:'Эконом',name:'Volkswagen Passat',year:'2004 · B5.5',body:'Седан · 1.8T',mileage:'244 000 км',price:78000,resale:112000,condition:62,engine:58,bodyCondition:64,asset:'volkswagen-passat-b55.glb',rotationY:Math.PI,width:1.9,length:4.7,x:29,z:49.5},
  {id:'bmw-m140i-f20',category:'Бизнес',name:'BMW M140i',year:'2018 · F20',body:'Хэтчбек · 3.0 Turbo',mileage:'145 000 км',price:185000,resale:260000,condition:70,engine:74,bodyCondition:72,asset:'bmw-m140i-f20.glb',rotationY:Math.PI,width:1.8,length:4.33,x:34,z:49.5},
  {id:'bmw-525i-e60',category:'Бизнес',name:'BMW 525i',year:'2007 · E60',body:'Седан · 2.5 бензин',mileage:'218 000 км',price:145000,resale:218000,condition:59,engine:55,bodyCondition:63,asset:'bmw-525i-e60.glb',rotationY:Math.PI,width:1.9,length:4.84,x:39,z:49.5},
  {id:'mercedes-e-w212',category:'Бизнес',name:'Mercedes-Benz E-Class',year:'2012 · W212',body:'Седан · E 250',mileage:'196 000 км',price:235000,resale:340000,condition:67,engine:69,bodyCondition:65,asset:'mercedes-e-w212.glb',rotationY:-Math.PI/2,width:1.9,length:4.87,x:26,z:56},
  {id:'bmw-m4-g82',category:'Бизнес',name:'BMW M4 CS',year:'2021 · G82',body:'Купе · 3.0 Twin Turbo',mileage:'38 000 км',price:920000,resale:1280000,condition:91,engine:95,bodyCondition:93,asset:'bmw-m4-g82.glb',rotationY:-Math.PI/2,width:2.0,length:4.79,x:34,z:56},
  {id:'audi-r8',category:'Бизнес',name:'Audi R8 V10',year:'2018 · Type 4S',body:'Купе · 5.2 V10',mileage:'33 000 км',price:1800000,resale:2450000,condition:91,engine:92,bodyCondition:89,asset:'audi-r8.glb',rotationY:Math.PI,width:1.94,length:4.43,x:45,z:56},
  {id:'bugatti-chiron',category:'Бизнес',name:'Bugatti Chiron Super Sport 300+',year:'2021',body:'Гиперкар · 8.0 W16',mileage:'8 500 км',price:12000000,resale:16500000,condition:96,engine:98,bodyCondition:96,asset:'bugatti-chiron.glb',rotationY:Math.PI,width:2.04,length:4.99,x:48,z:49.5},
  {id:'koenigsegg-jesko',category:'Бизнес',name:'Koenigsegg Jesko Attack',year:'2024',body:'Гиперкар · 5.0 V8 Twin Turbo',mileage:'1 200 км',price:25000000,resale:34000000,condition:99,engine:100,bodyCondition:99,asset:'koenigsegg-jesko.glb',rotationY:Math.PI,width:2.03,length:4.61,x:53,z:56},
  {id:'nissan-gtr-r35',category:'Бизнес',name:'Nissan GT-R R35',year:'2017',body:'Купе · 3.8 V6 Twin Turbo',mileage:'74 000 км',price:850000,resale:1300000,condition:84,engine:88,bodyCondition:83,asset:'nissan-gtr-r35.glb',rotationY:Math.PI/2,width:1.90,length:4.71,x:58,z:49.5},
  {id:'ford-mustang-gt',category:'Бизнес',name:'Ford Mustang GT',year:'2005',body:'Купе · 4.6 V8',mileage:'126 000 км',price:420000,resale:640000,condition:76,engine:79,bodyCondition:74,asset:'ford-mustang-2005.glb',rotationY:Math.PI,width:1.88,length:4.77,x:63,z:56},
  {id:'dodge-charger',category:'Бизнес',name:'Dodge Charger',year:'Классический muscle car',body:'Купе · V8',mileage:'91 000 км',price:520000,resale:790000,condition:80,engine:82,bodyCondition:78,asset:'dodge-charger.glb',rotationY:Math.PI,width:1.95,length:5.02,x:68,z:49.5},
  {id:'nissan-gtr-r34',category:'Премиум',name:'Nissan Skyline GT-R R34',year:'2001 · BNR34',body:'Купе · RB26DETT',mileage:'86 000 км',price:1080000,resale:1650000,condition:82,engine:86,bodyCondition:80,asset:'nissan-gtr-r34.glb',rotationY:Math.PI,width:1.78,length:4.60},
  {id:'toyota-supra-a90',category:'Премиум',name:'Toyota GR Supra A90',year:'2021 · A90',body:'Купе · 3.0 Turbo',mileage:'42 000 км',price:2850000,resale:4200000,condition:92,engine:94,bodyCondition:92,asset:'toyota-supra-a90.glb',rotationY:Math.PI/2,width:1.90,length:4.38,wheelAxis:'x'},
  {id:'executive-sedan',category:'Бизнес',name:'Executive Sedan',year:'Представительский седан',body:'Седан · V6',mileage:'68 000 км',price:175000,resale:260000,condition:78,engine:81,bodyCondition:77,asset:'executive-sedan.glb',rotationY:Math.PI,width:2.17,length:5.01,wheelAxis:'x'},
  {id:'sport-sedan',category:'Бизнес',name:'Sport Sedan',year:'Спортивный седан',body:'Седан · Turbo',mileage:'54 000 км',price:260000,resale:390000,condition:81,engine:84,bodyCondition:80,asset:'sport-sedan.glb',rotationY:Math.PI,width:2.10,length:4.81,wheelAxis:'x'},
  {id:'boxy-off-roader',category:'Бизнес',name:'Boxy Off-Roader 4x4',year:'Внедорожник',body:'Внедорожник · 4x4',mileage:'112 000 км',price:470000,resale:690000,condition:73,engine:78,bodyCondition:69,asset:'boxy-off-roader.glb',rotationY:Math.PI,width:2.29,length:4.86,wheelAxis:'x'},
  {id:'luxury-suv',category:'Премиум',name:'Luxury SUV',year:'Премиальный SUV',body:'Кроссовер · 4x4',mileage:'48 000 км',price:1200000,resale:1850000,condition:88,engine:91,bodyCondition:87,asset:'luxury-suv.glb',rotationY:Math.PI,width:2.35,length:4.96,wheelAxis:'x'},
  {id:'rear-engine-sports-coupe',category:'Премиум',name:'Rear-Engine Sports Coupe',year:'Спортивное купе',body:'Купе · оппозитный мотор',mileage:'36 000 км',price:1450000,resale:2100000,condition:89,engine:92,bodyCondition:88,asset:'rear-engine-sports-coupe.glb',rotationY:Math.PI,width:2.00,length:4.33,wheelAxis:'x'},
  {id:'grand-tourer',category:'Премиум',name:'Grand Tourer V12',year:'Гран-турер',body:'Купе · V12',mileage:'29 000 км',price:1500000,resale:2200000,condition:90,engine:94,bodyCondition:89,asset:'grand-tourer.glb',rotationY:Math.PI,width:2.08,length:4.78,wheelAxis:'x'},
  {id:'muscle-coupe',category:'Бизнес',name:'Muscle Coupe V8',year:'Американское купе',body:'Купе · V8',mileage:'78 000 км',price:840000,resale:1250000,condition:82,engine:86,bodyCondition:80,asset:'muscle-coupe.glb',rotationY:Math.PI,width:2.11,length:4.87,wheelAxis:'x'},
  {id:'hot-hatchback',category:'Бизнес',name:'Hot Hatchback',year:'Спортивный хэтчбек',body:'Хэтчбек · Turbo',mileage:'63 000 км',price:190000,resale:295000,condition:79,engine:82,bodyCondition:78,asset:'hot-hatchback.glb',rotationY:Math.PI,width:2.10,length:4.22,wheelAxis:'x'},
  {id:'wedge-supercar',category:'Гиперкар',name:'Wedge Supercar',year:'Среднемоторный суперкар',body:'Купе · V8',mileage:'8 200 км',price:4800000,resale:7000000,condition:96,engine:98,bodyCondition:95,asset:'wedge-supercar.glb',rotationY:Math.PI,width:2.15,length:4.46,wheelAxis:'x'},
  {id:'electric-hypercar',category:'Гиперкар',name:'Electric Hypercar',year:'Электрический гиперкар',body:'Купе · Electric AWD',mileage:'4 800 км',price:8500000,resale:12000000,condition:98,engine:99,bodyCondition:98,asset:'electric-hypercar.glb',rotationY:Math.PI,width:2.15,length:4.44,wheelAxis:'x'},
  {id:'american-v8-supercar',category:'Гиперкар',name:'American V8 Supercar',year:'Трековый суперкар',body:'Купе · V8',mileage:'12 000 км',price:4000000,resale:6000000,condition:95,engine:97,bodyCondition:94,asset:'american-v8-supercar.glb',rotationY:Math.PI,width:2.11,length:4.87,wheelAxis:'x'},
  {id:'luxury-limousine',category:'Премиум',name:'Luxury Limousine',year:'Coach-door limousine',body:'Лимузин · V8',mileage:'44 000 км',price:1650000,resale:2400000,condition:91,engine:94,bodyCondition:89,asset:'luxury-limousine.glb',rotationY:Math.PI,width:2.30,length:5.49},
  {id:'retro-city-car',category:'Эконом',name:'Retro City Car',year:'Компактный ретро-хэтчбек',body:'Хэтчбек · городской',mileage:'118 000 км',price:52000,resale:85000,condition:65,engine:69,bodyCondition:62,asset:'retro-city-car.glb',rotationY:Math.PI,width:1.93,length:3.59},
  {id:'electric-fastback',category:'Бизнес',name:'Electric Fastback',year:'Электрический фастбек',body:'Седан · Electric',mileage:'31 000 км',price:490000,resale:720000,condition:87,engine:91,bodyCondition:85,asset:'electric-fastback.glb',rotationY:Math.PI,width:2.10,length:4.60},
  {id:'mid-engine-supercar',category:'Гиперкар',name:'Mid-Engine Supercar',year:'Среднемоторный суперкар',body:'Купе · V8',mileage:'9 500 км',price:4400000,resale:6500000,condition:96,engine:98,bodyCondition:95,asset:'mid-engine-supercar.glb',rotationY:Math.PI,width:2.15,length:4.46},
  {id:'gt-race-supercar',category:'Гиперкар',name:'GT Race Supercar',year:'Гоночный GT',body:'Купе · Track',mileage:'5 700 км',price:4900000,resale:7200000,condition:97,engine:98,bodyCondition:96,asset:'gt-race-supercar.glb',rotationY:Math.PI,width:2.15,length:4.61},
  {id:'electric-super-gt',category:'Премиум',name:'Electric Super GT',year:'Электрический GT',body:'Фастбек · Electric AWD',mileage:'14 000 км',price:1900000,resale:2800000,condition:94,engine:97,bodyCondition:93,asset:'electric-super-gt.glb',rotationY:Math.PI,width:2.10,length:4.65},
  {id:'v12-grand-tourer',category:'Премиум',name:'V12 Grand Tourer',year:'Длиннокапотное купе',body:'Купе · V12',mileage:'21 000 км',price:2250000,resale:3300000,condition:93,engine:96,bodyCondition:92,asset:'v12-grand-tourer.glb',rotationY:Math.PI,width:2.08,length:4.78},
  {id:'front-engine-track-supercar',category:'Гиперкар',name:'Front-Engine Track Supercar',year:'Трековый суперкар',body:'Купе · V8',mileage:'7 200 км',price:3900000,resale:5800000,condition:96,engine:98,bodyCondition:95,asset:'front-engine-track-supercar.glb',rotationY:Math.PI,width:2.08,length:4.81},
  {id:'four-door-super-saloon',category:'Премиум',name:'Four-Door Super Saloon',year:'Спортивный суперседан',body:'Седан · V8',mileage:'26 000 км',price:1300000,resale:1950000,condition:91,engine:94,bodyCondition:90,asset:'four-door-super-saloon.glb',rotationY:Math.PI,width:2.10,length:4.81},
  {id:'super-suv',category:'Премиум',name:'Super SUV',year:'Высокопроизводительный SUV',body:'SUV · V8 AWD',mileage:'19 000 км',price:1700000,resale:2500000,condition:92,engine:95,bodyCondition:91,asset:'super-suv.glb',rotationY:Math.PI,width:2.35,length:4.96},
  {id:'skoda-octavia-a5-combi',category:'Эконом',name:'Skoda Octavia A5 Combi',year:'2009 · A5',body:'Универсал · 2.0 TDI',mileage:'214 000 км',price:98000,resale:148000,condition:68,engine:70,bodyCondition:65,asset:'skoda-octavia-a5-combi.glb',rotationY:Math.PI/2,width:1.77,length:4.57,wheelAxis:'z',wheelRadius:.322},
  {id:'volkswagen-beetle',category:'Эконом',name:'Volkswagen Beetle',year:'Классический Beetle',body:'Компакт · 1.6',mileage:'132 000 км',price:55000,resale:88000,condition:66,engine:69,bodyCondition:64,asset:'volkswagen-beetle.glb',rotationY:Math.PI/2,width:1.72,length:4.08,wheelAxis:'z'},
  {id:'subaru-wrx-sti',category:'Бизнес',name:'Subaru Impreza WRX STI',year:'2006 · GD',body:'Седан · 2.5 Turbo AWD',mileage:'168 000 км',price:640000,resale:930000,condition:76,engine:80,bodyCondition:74,asset:'subaru-wrx-sti.glb',rotationY:Math.PI/2,width:1.74,length:4.39,wheelAxis:'z'},
  {id:'chevrolet-caprice',category:'Бизнес',name:'Chevrolet Caprice Classic',year:'Классический американский седан',body:'Седан · V8',mileage:'190 000 км',price:220000,resale:345000,condition:69,engine:72,bodyCondition:67,asset:'chevrolet-caprice.glb',rotationY:Math.PI/2,width:2.00,length:5.30,wheelAxis:'z'},
  {id:'delorean-dmc-12',category:'Премиум',name:'DeLorean DMC-12',year:'1981 · DMC-12',body:'Купе · V6',mileage:'48 000 км',price:3200000,resale:4600000,condition:88,engine:86,bodyCondition:91,asset:'delorean-dmc-12.glb',rotationY:Math.PI/2,width:1.99,length:4.26,wheelAxis:'z'},
  {id:'citroen-2cv',category:'Эконом',name:'Citroën 2CV',year:'Классический 2CV',body:'Компакт · 0.6',mileage:'96 000 км',price:68000,resale:105000,condition:62,engine:65,bodyCondition:60,asset:'citroen-2cv.glb',rotationY:Math.PI/2,width:1.48,length:3.86,wheelAxis:'z'},
  {id:'jaguar-e-type',category:'Премиум',name:'Jaguar E-Type',year:'1962 · Series 1',body:'Купе · 4.2',mileage:'58 000 км',price:2800000,resale:3900000,condition:89,engine:91,bodyCondition:87,asset:'jaguar-e-type.glb',rotationY:Math.PI/2,width:1.66,length:4.44,wheelAxis:'z'},
  {id:'mclaren-p1',category:'Гиперкар',name:'McLaren P1',year:'2014 · P1',body:'Гиперкар · Hybrid V8',mileage:'9 500 км',price:60000000,resale:83000000,condition:98,engine:99,bodyCondition:98,asset:'mclaren-p1.glb',rotationY:Math.PI/2,width:1.95,length:4.60,wheelAxis:'z'},
  {id:'classic-mini',category:'Эконом',name:'Classic Mini',year:'Классический Mini',body:'Хэтчбек · городской',mileage:'104 000 км',price:75000,resale:120000,condition:66,engine:70,bodyCondition:63,asset:'classic-mini.glb',rotationY:Math.PI/2,width:1.55,length:3.05,wheelAxis:'z'}
];
function makeCar(def){
  const g=new THREE.Group();
  g.userData={
    id:def.id,name:def.name,type:def.body,width:def.width*1.2,length:def.length*1.2,
    wheels:[],wheelRadius:def.wheelRadius||.36,wheelAxis:['x','y','z'].includes(def.wheelAxis)?def.wheelAxis:'x',
    // GLB local orientation correction; world driving direction combines it with the parent yaw.
    modelYawOffset:Number(def.rotationY)||0,speed:0,asset:def.asset
  };
  mountAsset(def.asset,g,{width:def.width*1.2,depth:def.length*1.2,rotationY:def.rotationY,castShadow:true}).then(model=>{
    if(!model)return;
    // Repaint only the Golf body and roof materials; retain glass, chrome, lamps and interior.
    if(String(def.baseId||def.id||'').includes('vw-golf-r-mk6')){
      model.traverse(node=>{
        if(!node.isMesh)return;
        const list=Array.isArray(node.material)?node.material:[node.material];
        const recoloured=list.map(material=>{
          const materialName=String(material?.name||'').trim().toLowerCase();
          if(materialName!=='paint'&&materialName!=='paint_roof')return material;
          const clone=material.clone();
          clone.color.setHex(materialName==='paint_roof'?0x202c36:0x35566f);
          clone.metalness=.56;clone.roughness=.3;clone.needsUpdate=true;
          return clone;
        });
        node.material=Array.isArray(node.material)?recoloured:recoloured[0];
      });
    }
    // Rotate complete wheel pivot groups, never individual rim/tyre meshes.
    // On the Golf GLB these are WHEEL_LF/RF/LR/RR with their axle on local X.
    const pivotPattern=/^wheel[_-]*(?:lf|rf|lr|rr|fl|fr|rl|front[_-]?left|front[_-]?right|rear[_-]?left|rear[_-]?right)$/i;
    model.traverse(node=>{
      if(!node.isMesh&&node.children?.length&&pivotPattern.test(String(node.name||''))){
        g.userData.wheels.push({pivot:node,axis:g.userData.wheelAxis});
      }
    });
    if(!g.userData.wheels.length){
      console.info('No separate wheel pivots in model; wheels kept static rather than rotating around the wrong center:',def.id);
    }
  });
  return g;
}
function vehicleModelYawOffset(vehicle){
  return Number(vehicle?.userData?.modelYawOffset)||0;
}
function vehicleWorldYaw(vehicle){
  return (Number(vehicle?.rotation?.y)||0)+vehicleModelYawOffset(vehicle);
}
function setVehicleWorldYaw(vehicle,yaw){
  if(!vehicle?.rotation)return;
  vehicle.rotation.y=Number(yaw||0)-vehicleModelYawOffset(vehicle);
}
function vehicleRecord(def){
  return {
    baseId:def.baseId||def.id,name:def.name,year:def.year||'Автомобиль с авторынка',
    body:def.body||'Седан',category:def.category||'Эконом',price:Number(def.price)||0,
    resale:Number(def.resale)||0,condition:Number(def.condition)||60,
    engine:Number(def.engine)||60,bodyCondition:Number(def.bodyCondition)||60,
    estimatedRepair:Number(def.estimatedRepair)||0,repairRequired:def.repairRequired===true,
    source:def.source||'market',
    asset:def.asset,rotationY:Number(def.rotationY)||0,
    width:Number(def.width)||1.9,length:Number(def.length)||4.6,
    wheelAxis:['x','y','z'].includes(def.wheelAxis)?def.wheelAxis:'x'
  };
}
const auctionVehicleModels={
  'golf-v':{asset:'vw-golf-r-mk6.glb',baseId:'vw-golf-r-mk6',width:2.02,length:4.21,rotationY:Math.PI},
  'passat-b55':{asset:'volkswagen-passat-b55.glb',baseId:'volkswagen-passat-b55',width:1.9,length:4.7,rotationY:Math.PI},
  'bmw-m140i':{asset:'bmw-m140i-f20.glb',baseId:'bmw-m140i-f20',width:1.8,length:4.33,rotationY:Math.PI},
  'focus-3':{asset:'hot-hatchback.glb',baseId:'hot-hatchback',width:2.10,length:4.22,rotationY:Math.PI,wheelAxis:'x'},
  'octavia-a5':{asset:'skoda-octavia-a5-combi.glb',baseId:'skoda-octavia-a5-combi',width:1.77,length:4.57,rotationY:Math.PI/2,wheelAxis:'z'},
  'octavia-a7':{asset:'skoda-octavia-a5-combi.glb',baseId:'skoda-octavia-a5-combi',width:1.77,length:4.57,rotationY:Math.PI/2,wheelAxis:'z'},
  'passat-b7':{asset:'volkswagen-passat-b55.glb',baseId:'volkswagen-passat-b55',width:1.9,length:4.7,rotationY:Math.PI},
  'bmw-e60':{asset:'bmw-525i-e60.glb',baseId:'bmw-525i-e60',width:1.9,length:4.84,rotationY:Math.PI},
  'mercedes-w212':{asset:'mercedes-e-w212.glb',baseId:'mercedes-e-w212',width:1.9,length:4.87,rotationY:-Math.PI/2},
  'audi-a6':{asset:'executive-sedan.glb',baseId:'executive-sedan',width:2.17,length:5.01,rotationY:Math.PI,wheelAxis:'x'},
  'audi-r8':{asset:'audi-r8.glb',baseId:'audi-r8',width:1.94,length:4.43,rotationY:Math.PI},
  'bmw-m4':{asset:'bmw-m4-g82.glb',baseId:'bmw-m4-g82',width:2.0,length:4.79,rotationY:-Math.PI/2},
  'bugatti-chiron':{asset:'bugatti-chiron.glb',baseId:'bugatti-chiron',width:2.04,length:4.99,rotationY:Math.PI},
  'koenigsegg-jesko':{asset:'koenigsegg-jesko.glb',baseId:'koenigsegg-jesko',width:2.03,length:4.61,rotationY:Math.PI},
  'nissan-gtr-r35':{asset:'nissan-gtr-r35.glb',baseId:'nissan-gtr-r35',width:1.90,length:4.71,rotationY:Math.PI/2},
  'ford-mustang-gt':{asset:'ford-mustang-2005.glb',baseId:'ford-mustang-gt',width:1.88,length:4.77,rotationY:Math.PI},
  'dodge-charger':{asset:'dodge-charger.glb',baseId:'dodge-charger',width:1.95,length:5.02,rotationY:Math.PI},
  'nissan-gtr-r34':{asset:'nissan-gtr-r34.glb',baseId:'nissan-gtr-r34',width:1.78,length:4.60,rotationY:Math.PI},
  'toyota-supra-a90':{asset:'toyota-supra-a90.glb',baseId:'toyota-supra-a90',width:1.90,length:4.38,rotationY:Math.PI/2,wheelAxis:'x'},
  'executive-sedan':{asset:'executive-sedan.glb',baseId:'executive-sedan',width:2.17,length:5.01,rotationY:Math.PI,wheelAxis:'x'},
  'sport-sedan':{asset:'sport-sedan.glb',baseId:'sport-sedan',width:2.10,length:4.81,rotationY:Math.PI,wheelAxis:'x'},
  'boxy-off-roader':{asset:'boxy-off-roader.glb',baseId:'boxy-off-roader',width:2.29,length:4.86,rotationY:Math.PI,wheelAxis:'x'},
  'luxury-suv':{asset:'luxury-suv.glb',baseId:'luxury-suv',width:2.35,length:4.96,rotationY:Math.PI,wheelAxis:'x'},
  'rear-engine-sports-coupe':{asset:'rear-engine-sports-coupe.glb',baseId:'rear-engine-sports-coupe',width:2.00,length:4.33,rotationY:Math.PI,wheelAxis:'x'},
  'grand-tourer':{asset:'grand-tourer.glb',baseId:'grand-tourer',width:2.08,length:4.78,rotationY:Math.PI,wheelAxis:'x'},
  'muscle-coupe':{asset:'muscle-coupe.glb',baseId:'muscle-coupe',width:2.11,length:4.87,rotationY:Math.PI,wheelAxis:'x'},
  'hot-hatchback':{asset:'hot-hatchback.glb',baseId:'hot-hatchback',width:2.10,length:4.22,rotationY:Math.PI,wheelAxis:'x'},
  'wedge-supercar':{asset:'wedge-supercar.glb',baseId:'wedge-supercar',width:2.15,length:4.46,rotationY:Math.PI,wheelAxis:'x'},
  'electric-hypercar':{asset:'electric-hypercar.glb',baseId:'electric-hypercar',width:2.15,length:4.44,rotationY:Math.PI,wheelAxis:'x'},
  'american-v8-supercar':{asset:'american-v8-supercar.glb',baseId:'american-v8-supercar',width:2.11,length:4.87,rotationY:Math.PI,wheelAxis:'x'},
  'luxury-limousine':{asset:'luxury-limousine.glb',baseId:'luxury-limousine',width:2.30,length:5.49,rotationY:Math.PI},
  'retro-city-car':{asset:'retro-city-car.glb',baseId:'retro-city-car',width:1.93,length:3.59,rotationY:Math.PI},
  'electric-fastback':{asset:'electric-fastback.glb',baseId:'electric-fastback',width:2.10,length:4.60,rotationY:Math.PI},
  'mid-engine-supercar':{asset:'mid-engine-supercar.glb',baseId:'mid-engine-supercar',width:2.15,length:4.46,rotationY:Math.PI},
  'gt-race-supercar':{asset:'gt-race-supercar.glb',baseId:'gt-race-supercar',width:2.15,length:4.61,rotationY:Math.PI},
  'electric-super-gt':{asset:'electric-super-gt.glb',baseId:'electric-super-gt',width:2.10,length:4.65,rotationY:Math.PI},
  'v12-grand-tourer':{asset:'v12-grand-tourer.glb',baseId:'v12-grand-tourer',width:2.08,length:4.78,rotationY:Math.PI},
  'front-engine-track-supercar':{asset:'front-engine-track-supercar.glb',baseId:'front-engine-track-supercar',width:2.08,length:4.81,rotationY:Math.PI},
  'four-door-super-saloon':{asset:'four-door-super-saloon.glb',baseId:'four-door-super-saloon',width:2.10,length:4.81,rotationY:Math.PI},
  'super-suv':{asset:'super-suv.glb',baseId:'super-suv',width:2.35,length:4.96,rotationY:Math.PI},
  'skoda-octavia-a5-combi':{asset:'skoda-octavia-a5-combi.glb',baseId:'skoda-octavia-a5-combi',width:1.77,length:4.57,rotationY:Math.PI/2,wheelAxis:'z'},
  'volkswagen-beetle':{asset:'volkswagen-beetle.glb',baseId:'volkswagen-beetle',width:1.72,length:4.08,rotationY:Math.PI/2,wheelAxis:'z'},
  'subaru-wrx-sti':{asset:'subaru-wrx-sti.glb',baseId:'subaru-wrx-sti',width:1.74,length:4.39,rotationY:Math.PI/2,wheelAxis:'z'},
  'chevrolet-caprice':{asset:'chevrolet-caprice.glb',baseId:'chevrolet-caprice',width:2.00,length:5.30,rotationY:Math.PI/2,wheelAxis:'z'},
  'delorean-dmc-12':{asset:'delorean-dmc-12.glb',baseId:'delorean-dmc-12',width:1.99,length:4.26,rotationY:Math.PI/2,wheelAxis:'z'},
  'citroen-2cv':{asset:'citroen-2cv.glb',baseId:'citroen-2cv',width:1.48,length:3.86,rotationY:Math.PI/2,wheelAxis:'z'},
  'jaguar-e-type':{asset:'jaguar-e-type.glb',baseId:'jaguar-e-type',width:1.66,length:4.44,rotationY:Math.PI/2,wheelAxis:'z'},
  'mclaren-p1':{asset:'mclaren-p1.glb',baseId:'mclaren-p1',width:1.95,length:4.60,rotationY:Math.PI/2,wheelAxis:'z'},
  'classic-mini':{asset:'classic-mini.glb',baseId:'classic-mini',width:1.55,length:3.05,rotationY:Math.PI/2,wheelAxis:'z'}
};
function auctionCarRecord(car){
  const storedId=String(car.vehicleId||car.id||'');
  const resolvedId=car.vehicleId||Object.keys(auctionVehicleModels).find(id=>storedId===id||storedId.startsWith(id+'-'));
  const model=auctionVehicleModels[resolvedId]||auctionVehicleModels['audi-a6'];
  const template=carCatalogue.find(item=>item.id===model.baseId)||carCatalogue[0];
  return {
    baseId:model.baseId,name:car.model||car.name||'Автомобиль с аукциона',
    year:'Аукционный лот',body:template.body,category:car.category||template.category,
    price:Number(car.purchasePrice||0)+Number(car.fees||0),
    resale:Number(car.marketPrice||template.resale),
    condition:Number(car.condition||60),engine:Number(car.engineCondition||60),
    bodyCondition:Number(car.bodyCondition||60),asset:model.asset,
    estimatedRepair:Number(car.estimatedRepair)||0,repairRequired:car.repairRequired===true,
    source:car.source||'auction',
    rotationY:model.rotationY,width:model.width,length:model.length,wheelAxis:model.wheelAxis||'x'
  };
}
let scrapyardDisplayVehicle=null;
let scrapyardDisplayLotId='';
let scrapyardAwardToastLotId='';
function scrapyardVehicleRecord(lot){
  const model=auctionVehicleModels[lot.vehicleId]||auctionVehicleModels['audi-a6'];
  const template=carCatalogue.find(item=>item.id===model.baseId)||carCatalogue[0];
  return {
    ...template,
    id:'scrapyard-display-'+lot.id,
    baseId:model.baseId,
    name:lot.name,
    year:'Автомобиль со свалки',
    category:lot.category,
    price:lot.openingPrice,
    resale:lot.marketPrice,
    condition:lot.condition,
    engine:lot.engineCondition,
    bodyCondition:lot.bodyCondition,
    estimatedRepair:lot.repairCost,
    repairRequired:true,
    source:'scrapyard',
    asset:model.asset,
    rotationY:model.rotationY,
    width:model.width,
    length:model.length
  };
}
function renderScrapyardVehicle(lot){
  if(!lot||scrapyardDisplayLotId===lot.id)return;
  if(scrapyardDisplayVehicle){
    scene.remove(scrapyardDisplayVehicle);
    if(scrapyardDisplayVehicle.userData.scrapDebris)scene.remove(scrapyardDisplayVehicle.userData.scrapDebris);
  }
  const record=scrapyardVehicleRecord(lot);
  scrapyardDisplayVehicle=makeCar(record);
  scrapyardDisplayVehicle.position.set(11,.15,126);
  scrapyardDisplayVehicle.rotation.y=Math.PI*.5;
  scene.add(scrapyardDisplayVehicle);
  scrapyardDisplayLotId=lot.id;
  // Loose tyres and scrap parts make the delivery bay read as a damaged-car intake yard.
  const debris= new THREE.Group();
  debris.position.set(11,.02,126);
  for(const [x,z,r] of [[-2.8,-1.5,.48],[3.1,1.4,.42],[2.5,-2.1,.36]]){
    const tyre=new THREE.Mesh(new THREE.TorusGeometry(r,.12,8,18),mat(0x171b1d,.98));
    tyre.rotation.x=Math.PI/2;tyre.position.set(x,.26,z);debris.add(tyre);
  }
  for(const [x,z] of [[-3.1,2.5],[3.2,-2.7]]){
    const part=box(debris,x,.22,z,.75,.24,.52,mat(0x62584d,.95),{cast:false});
    part.rotation.y=.35;
  }
  scene.add(debris);
  scrapyardDisplayVehicle.userData.scrapDebris=debris;
}

function spawnActiveVehicle(record,layout){
  const vehicle=makeCar({...record,id:'active-'+(state.activeInventoryId||record.baseId||record.name)});
  scene.add(vehicle);
  const parking=garageSlotWorld(0,layout,state.companyLevel||1);
  vehicle.position.set(parking.x,.15,parking.z);
  marketCar=vehicle;state.currentVehicle=vehicle;
  return vehicle;
}
const staffFleetVisuals=new Map();
const staffVehicleRoutes=new Map();
const staffVehicleStatuses=new Map();

function staffServiceSite(layout){
  return serviceSites.find(site=>site.slot===layout.slot)||{
    slot:layout.slot,x:layout.x,z:(layout.side==='north'?1:-1)*21.2,
    side:layout.side==='north'?1:-1,
    bay:{x:layout.x,z:(layout.side==='north'?1:-1)*12.4}
  };
}
function staffVehicleParking(car,layout){
  const companyCars=(state.ownedCars||[]).filter(item=>item.staffManaged);
  const index=Math.max(0,companyCars.findIndex(item=>item.id===car.id));
  const slot=Number.isInteger(Number(car.parkingSlot))?Number(car.parkingSlot):index+1;
  return garageSlotWorld(slot,layout,state.companyLevel||1);
}
function staffParkingAisleZ(car,layout){
  const dir=layout.side==='north'?1:-1;
  const scale=dealershipGrowth(state.companyLevel||1);
  const {columns}=garageGrid(state.companyLevel||1);
  const slot=Number.isInteger(Number(car.parkingSlot))?Number(car.parkingSlot):0;
  const row=Math.floor(slot/columns);
  const driveway=staffParkingDriveway(layout);
  return driveway.z-dir*row*12.5*scale.z;
}
function staffServiceBay(car,layout){
  const site=staffServiceSite(layout);
  const slot=serviceSlotIndex(car.serviceBaySlot,10)??0;
  return serviceLiftWorld(site,slot);
}
function staffServiceRoadX(layout){
  const site=staffServiceSite(layout);
  return Number(site.serviceRoadX)||site.x+(site.x<0?-1:1)*SERVICE_ACCESS_ROAD_OFFSET;
}
function staffServiceQueuePosition(car,layout){
  const slot=serviceSlotIndex(car.serviceQueueSlot,10)??serviceSlotIndex(car.serviceQueueOriginSlot,10)??0;
  return serviceQueueWorld(staffServiceSite(layout),slot);
}
function refreshServiceFacilityVisuals(){
  for(const site of serviceSites){
    (site.bayPads||[]).forEach((pad,index)=>{pad.visible=index<(Number(state.serviceLiftCount)||1);});
  }
}
function staffRoadApproach(layout){
  const dir=layout.side==='north'?1:-1;
  return {x:layout.x,z:layout.z+dir*18.5};
}
function staffBypassX(layout){
  const side=layout.x<0?-1:1;
  return layout.x+side*(garagePadWidth(state.companyLevel||1)/2+5.5);
}
function staffParkingDriveway(layout){
  const dir=layout.side==='north'?1:-1;
  const front=dealershipFront(layout);
  const scale=dealershipGrowth(state.companyLevel||1);
  return {x:layout.x,z:layout.z+(-front-dir*7.9)*scale.z};
}
function startStaffVehicleRoute(id,vehicle,points,arrivalAt=0,expectedStatus='',options={}){
  const routePoints=points.map(point=>({x:Number(point.x),z:Number(point.z)}));
  if(routePoints.length<2)return;
  let length=0;
  for(let i=1;i<routePoints.length;i++)length+=Math.hypot(routePoints[i].x-routePoints[i-1].x,routePoints[i].z-routePoints[i-1].z);
  if(length<.1)return;
  const startsImmediately=!activeStaffRouteId||!staffVehicleRoutes.has(activeStaffRouteId);
  if(startsImmediately){vehicle.position.set(routePoints[0].x,.16,routePoints[0].z);vehicle.visible=true;}
  else if(options.hideWhileQueued){vehicle.visible=false;}
  staffVehicleRoutes.set(id,{
    vehicle,points:routePoints,segment:1,length,speed:0,distance:0,waiting:false,
    started:startsImmediately,arrivalAt:Number(arrivalAt)||0,expectedStatus,
    hideWhileQueued:!!options.hideWhileQueued,finalYaw:Number.isFinite(options.finalYaw)?options.finalYaw:null
  });
  if(startsImmediately)activeStaffRouteId=id;
}
function startStaffInboundRoute(id,vehicle,car,layout){
  const target=staffVehicleParking(car,layout);
  const approach=staffRoadApproach(layout);
  const aisleZ=staffParkingAisleZ(car,layout);
  const bypassX=staffBypassX(layout);
  const outside=layout.x<0?-1:1;
  startStaffVehicleRoute(id,vehicle,[
    {x:layout.x+outside*42,z:0},
    {x:bypassX,z:0},
    {x:bypassX,z:approach.z},
    {x:bypassX,z:aisleZ},
    {x:target.x,z:aisleZ},
    target
  ],Number(car.deliveredAt)||0,'in-transit',{hideWhileQueued:true,finalYaw:layout.side==='north'?Math.PI:0});
}
function serviceLiftApproachLaneZ(site,slot){
  const row=Math.floor((serviceSlotIndex(slot,10)??0)/5);
  return row===0?site.bay.z-site.side*6.5:site.z+site.side*19;
}
function startStaffServiceRoute(id,vehicle,car,layout){
  const from={x:vehicle.position.x,z:vehicle.position.z};
  const queueSlot=serviceSlotIndex(car.serviceQueueSlot,10);
  const liftSlot=serviceSlotIndex(car.serviceBaySlot,10);
  const target=queueSlot!==null?staffServiceQueuePosition(car,layout):staffServiceBay(car,layout);
  const site=staffServiceSite(layout);
  const roadX=staffServiceRoadX(layout);
  const aisleZ=staffParkingAisleZ(car,layout);
  const approachZ=queueSlot!==null?target.z:serviceLiftApproachLaneZ(site,liftSlot);
  const finalYaw=layout.side==='north'?Math.PI:0;
  // Leave the parking aisle, join the private workshop road, then use a
  // clear side approach into the reserved queue bay or lift row.
  startStaffVehicleRoute(id,vehicle,[
    from,{x:from.x,z:aisleZ},{x:roadX,z:aisleZ},
    {x:roadX,z:approachZ},{x:target.x,z:approachZ},target
  ],Number(car.serviceArrivalAt)||0,'to-service',{finalYaw});
}
function startStaffLiftRoute(id,vehicle,car,layout){
  const from={x:vehicle.position.x,z:vehicle.position.z};
  const target=staffServiceBay(car,layout);
  const site=staffServiceSite(layout);
  const roadX=staffServiceRoadX(layout);
  const approachZ=serviceLiftApproachLaneZ(site,car.serviceBaySlot);
  startStaffVehicleRoute(id,vehicle,car,[
    from,{x:roadX,z:from.z},{x:roadX,z:approachZ},
    {x:target.x,z:approachZ},target
  ],Number(car.serviceArrivalAt)||0,'moving-to-lift',{finalYaw:layout.side==='north'?Math.PI:0});
}
function startStaffReturnRoute(id,vehicle,car,layout){
  const target=staffVehicleParking(car,layout);
  const from={x:vehicle.position.x,z:vehicle.position.z};
  const site=staffServiceSite(layout);
  const roadX=staffServiceRoadX(layout);
  const liftSlot=serviceSlotIndex(car.returnFromServiceBaySlot,10)??serviceSlotIndex(car.serviceBaySlot,10)??0;
  const approachZ=serviceLiftApproachLaneZ(site,liftSlot);
  const aisleZ=staffParkingAisleZ(car,layout);
  startStaffVehicleRoute(id,vehicle,[
    from,{x:from.x,z:approachZ},{x:roadX,z:approachZ},
    {x:roadX,z:aisleZ},{x:target.x,z:aisleZ},target
  ],Number(car.returnAt)||0,'returning-to-showroom',{finalYaw:layout.side==='north'?Math.PI:0});
}
function positionStaffVehicleAtService(vehicle,car,layout){
  const site=staffServiceSite(layout);
  const slot=serviceSlotIndex(car.serviceBaySlot,10)??serviceSlotIndex(car.returnFromServiceBaySlot,10)??0;
  const bay=serviceLiftWorld(site,slot);
  vehicle.position.set(bay.x,.16,bay.z);
  setVehicleWorldYaw(vehicle,layout.side==='north'?Math.PI:0);
}
function positionStaffVehicleInQueue(vehicle,car,layout){
  const queue=staffServiceQueuePosition(car,layout);
  vehicle.position.set(queue.x,.16,queue.z);
  setVehicleWorldYaw(vehicle,layout.side==='north'?Math.PI:0);
}
let activeStaffRouteId=null;
function vehicleObb(vehicle,x=vehicle.position.x,z=vehicle.position.z,yaw=vehicleWorldYaw(vehicle)){
  const width=Math.max(1.7,Math.min(3.9,Number(vehicle.userData.width)||2.25));
  const length=Math.max(3.2,Math.min(13.5,Number(vehicle.userData.length)||5.5));
  return {
    x,z,yaw,
    halfWidth:width*.5+.12,
    halfLength:length*.5+.28,
    rightX:Math.cos(yaw),rightZ:-Math.sin(yaw),
    forwardX:-Math.sin(yaw),forwardZ:-Math.cos(yaw)
  };
}
function vehicleObbsOverlap(a,b){
  const axes=[[a.rightX,a.rightZ],[a.forwardX,a.forwardZ],[b.rightX,b.rightZ],[b.forwardX,b.forwardZ]];
  const dx=b.x-a.x,dz=b.z-a.z;
  for(const [ax,az] of axes){
    const distance=Math.abs(dx*ax+dz*az);
    const radiusA=a.halfWidth*Math.abs(a.rightX*ax+a.rightZ*az)+a.halfLength*Math.abs(a.forwardX*ax+a.forwardZ*az);
    const radiusB=b.halfWidth*Math.abs(b.rightX*ax+b.rightZ*az)+b.halfLength*Math.abs(b.forwardX*ax+b.forwardZ*az);
    if(distance>=radiusA+radiusB)return false;
  }
  return true;
}
function anyVehicleBlocks(candidate,excludeId=null,excludeVehicle=null){
  const overlaps=other=>{
    if(!other||other===excludeVehicle||other.visible===false)return false;
    return vehicleObbsOverlap(candidate,vehicleObb(other));
  };
  // Company vehicles remain physical obstacles, while stationary market display
  // cars are not traffic and must not permanently trap a delivery route.
  for(const [otherId,other] of staffFleetVisuals){
    if(otherId!==excludeId&&overlaps(other))return true;
  }
  const ownCar=state.currentVehicle;
  if(ownCar&&overlaps(ownCar))return true;
  return false;
}
function staffVehiclePathBlocked(id,vehicle,x,z,yaw){
  const candidate=vehicleObb(vehicle,x,z,yaw);
  return anyVehicleBlocks(candidate,id,vehicle);
}
function nextStaffRouteId(){
  const first=staffVehicleRoutes.keys().next();
  return first.done?null:first.value;
}
function updateStaffVehicleAnimations(dt){
  if(!staffVehicleRoutes.has(activeStaffRouteId))activeStaffRouteId=nextStaffRouteId();
  if(!activeStaffRouteId)return;
  // One service car at a time uses the dedicated marked workshop road.
  // Vehicles waiting in side bays remain clear of the driving lane.
  const id=activeStaffRouteId;
  const route=staffVehicleRoutes.get(id);
  if(!route){activeStaffRouteId=null;return;}
  const vehicle=route.vehicle;
  if(!route.started){
    if(route.hideWhileQueued)vehicle.position.set(route.points[0].x,.16,route.points[0].z);
    vehicle.visible=true;
    route.started=true;
  }
  if(!route.speed){
    const serviceRoute=route.expectedStatus==='to-service'||
      route.expectedStatus==='moving-to-lift'||route.expectedStatus==='returning-to-showroom';
    if(serviceRoute){
      // Service vehicles move at a calm 6.2 world-units/second, with a
      // 7.5-second minimum route time instead of the old 2.2–6.5s sprint.
      route.speed=Math.min(6.2,route.length/7.5);
    }else{
      const remaining=route.arrivalAt>0?route.arrivalAt-Date.now():0;
      const durationMs=clamp(remaining>0?remaining:18000,9000,45000);
      route.speed=route.length/(durationMs/1000);
    }
  }
  let distanceToMove=route.speed*dt;
  let routeStepGuard=0;
  while(distanceToMove>0&&route.segment<route.points.length&&routeStepGuard++<route.points.length*2){
    const target=route.points[route.segment];
    const dx=target.x-vehicle.position.x,dz=target.z-vehicle.position.z;
    const distance=Math.hypot(dx,dz);
    if(distance<.03){vehicle.position.set(target.x,.16,target.z);route.segment++;continue;}
    const nextYaw=Math.atan2(-dx,-dz);
    const step=Math.min(distance,distanceToMove);
    const nx=vehicle.position.x+dx/distance*step;
    const nz=vehicle.position.z+dz/distance*step;
    if(staffVehiclePathBlocked(id,vehicle,nx,nz,nextYaw)){
      route.waiting=true;
      route.blockedFor=(Number(route.blockedFor)||0)+dt;
      vehicle.userData.speed=0;
      // Yield the route token after a prolonged obstruction so other cars can
      // clear the shared driveway; the blocked vehicle remains queued safely.
      if(route.blockedFor>=8){
        route.blockedFor=0;
        staffVehicleRoutes.delete(id);
        staffVehicleRoutes.set(id,route);
        activeStaffRouteId=null;
      }
      break;
    }
    route.waiting=false;
    route.blockedFor=0;
    setVehicleWorldYaw(vehicle,nextYaw);
    vehicle.position.x=nx;
    vehicle.position.z=nz;
    const radius=Number(vehicle.userData.wheelRadius)||.36;
    (vehicle.userData.wheels||[]).forEach(({pivot,axis})=>{pivot.rotation[axis]+=step/radius;});
    route.distance+=step;
    distanceToMove-=step;
    if(step>=distance-.001){vehicle.position.set(target.x,.16,target.z);route.segment++;}
  }
  if(route.segment>=route.points.length){
    const last=route.points[route.points.length-1];
    vehicle.position.set(last.x,.16,last.z);
    if(route.finalYaw!==null)setVehicleWorldYaw(vehicle,route.finalYaw);
    vehicle.userData.speed=0;
    staffVehicleRoutes.delete(id);
    activeStaffRouteId=null;
    void notifyStaffVehicleRouteArrived(id,route.expectedStatus);
  }
}
async function notifyStaffVehicleRouteArrived(carId,expectedStatus){
  if(!accountProfile||!authToken||!expectedStatus)return;
  try{
    const result=await apiRequest('/staff/vehicle-arrived',{
      method:'POST',body:JSON.stringify({carId,expectedStatus})
    });
    const remote=result.save||{};
    for(const key of ['cash','ownedCars','totalProfit','sales','companyXp','companyLevel','dealershipLevel','staff','staffLog','staffInbox','staffVehicleHistory','staffAutomation','staffAutomationNextAt','staffProcurementBudgetPct','staffTargetMarginPct','staffProcurementRecentModels','serviceEmployeeSlots','serviceToolLevel','serviceLiftCount']){
      if(remote[key]!==undefined)state[key]=remote[key];
    }
    state.staffRevision=Math.max(0,Number(result.revision)||state.staffRevision);
    refreshCompanyLevel(false);
    refreshStaffFleetDisplay();
    updateHud();
    renderSmsPanel();
    renderActivityFeed();
    try{localStorage.setItem(SAVE_KEY,JSON.stringify(savedState()));}catch{}
  }catch(error){
    console.warn('Staff vehicle arrival could not be confirmed:',error.message);
  }
}
function staffCarStatusText(status){
  return ({
    'in-transit':'Едет от поставщика на своё место',
    'needs-repair':'На парковке · ждёт отправки в сервис',
    'to-service':'Едет в автосервис',
    'service-queue':'Очередь автосервиса · ждёт подъёмник',
    'moving-to-lift':'Заезжает на подъёмник',
    'in-service':'На подъёмнике · проходит ремонт',
    'returning-to-showroom':'Возвращается на своё парковочное место',
    'ready-for-sale':'На парковке · готов к продаже'
  })[status]||'В обработке';
}
function refreshStaffFleetDisplay(){
  if(!accountProfile)return;
  const layout=dealershipLayouts.find(item=>item.slot===Number(accountProfile?.dealershipSlot))||dealershipLayouts[0];
  const roster=(state.ownedCars||[]).filter(car=>car.staffManaged).slice(0,30);
  const visibleIds=new Set(roster.map(car=>car.id));
  for(const [id,vehicle] of staffFleetVisuals){
    if(!visibleIds.has(id)){
      scene.remove(vehicle);
      staffFleetVisuals.delete(id);
      staffVehicleRoutes.delete(id);
      if(activeStaffRouteId===id)activeStaffRouteId=null;
      staffVehicleStatuses.delete(id);
    }
  }
  roster.forEach(car=>{
    const id=car.id;
    const parking=staffVehicleParking(car,layout);
    let vehicle=staffFleetVisuals.get(id);
    if(!vehicle){
      const record=auctionCarRecord(car);
      vehicle=makeCar({...record,id:'staff-stock-'+car.id});
      scene.add(vehicle);
      staffFleetVisuals.set(id,vehicle);
      vehicle.position.set(parking.x,.16,parking.z);
    }
    const queuedRoute=staffVehicleRoutes.get(id);
    if(!queuedRoute?.hideWhileQueued)vehicle.visible=true;
    const status=car.businessStatus||'ready-for-sale';
    const previous=staffVehicleStatuses.get(id);
    if(previous!==status){
      staffVehicleRoutes.delete(id);
      if(status==='in-transit'){
        startStaffInboundRoute(id,vehicle,car,layout);
      }else if(status==='to-service'){
        // A newly synced task starts from the actual bay, then takes the full road route.
        if(previous===undefined)vehicle.position.set(parking.x,.16,parking.z);
        startStaffServiceRoute(id,vehicle,car,layout);
      }else if(status==='service-queue'){
        positionStaffVehicleInQueue(vehicle,car,layout);
      }else if(status==='moving-to-lift'){
        if(previous===undefined)positionStaffVehicleInQueue(vehicle,car,layout);
        startStaffLiftRoute(id,vehicle,car,layout);
      }else if(status==='in-service'){
        positionStaffVehicleAtService(vehicle,car,layout);
      }else if(status==='returning-to-showroom'){
        if(previous===undefined)positionStaffVehicleAtService(vehicle,car,layout);
        startStaffReturnRoute(id,vehicle,car,layout);
      }else{
        vehicle.position.set(parking.x,.16,parking.z);
        setVehicleWorldYaw(vehicle,layout.side==='north'?Math.PI:0);
      }
      staffVehicleStatuses.set(id,status);
    }else if(!staffVehicleRoutes.has(id)){
      if(status==='in-service')positionStaffVehicleAtService(vehicle,car,layout);
      else if(status==='service-queue')positionStaffVehicleInQueue(vehicle,car,layout);
      else if(status==='needs-repair'||status==='ready-for-sale'){
        vehicle.position.set(parking.x,.16,parking.z);
      }
    }
  });
}
function openStaffCarInfo(carId){
  const car=(state.ownedCars||[]).find(item=>item.id===carId);
  if(!car)return;
  const purchase=Number(car.purchasePrice)||0;
  const repair=Number(car.repairSpent)||Number(car.estimatedRepair)||0;
  const plannedSale=Number(car.marketPrice)||0;
  const cost=purchase+repair;
  const expectedProfit=plannedSale-cost;
  const margin=cost>0?expectedProfit/cost*100:0;
  const repairLabel=car.repairRequired||Number(car.estimatedRepair)>0?'Предстоит: '+money(Number(car.estimatedRepair)||repair):'Оплачен: '+money(repair);
  const status=staffCarStatusText(car.businessStatus);
  const body='<div class="game-card"><div class="eyebrow">'+escapeStaffText(car.category||'АВТОМOBILE')+'</div><h3>'+escapeStaffText(car.model||car.name||'Автомобиль')+'</h3><div class="muted">'+status+'</div>'+
    '<div class="stat-row"><span>Купили за</span><strong>'+money(purchase)+'</strong></div>'+
    '<div class="stat-row"><span>Ремонт</span><strong>'+repairLabel+'</strong></div>'+
    '<div class="stat-row"><span>План продажи</span><strong>'+money(plannedSale)+'</strong></div>'+
    '<div class="stat-row"><span>Себестоимость с ремонтом</span><strong>'+money(cost)+'</strong></div>'+
    '<div class="stat-row"><span>Ожидаемая прибыль</span><strong>'+money(expectedProfit)+'</strong></div>'+
    '<div class="stat-row"><span>Маржа</span><strong>'+margin.toFixed(1)+'%</strong></div></div>';
  modal('Карточка автомобиля','Осмотр служебного автомобиля на парковке или у автосервиса.',body);
}

// replaces the previous static fleet parking display
const marketSlots=[
  {x:-122,z:99},{x:-115,z:99},{x:-108,z:99},{x:-101,z:99},{x:-94,z:99},
  {x:-50,z:99},{x:-43,z:99},{x:-36,z:99},{x:-29,z:99},{x:-22,z:99},
  {x:22,z:99},{x:29,z:99},{x:36,z:99},{x:43,z:99},{x:50,z:99},
  {x:94,z:99},{x:101,z:99},{x:108,z:99},{x:115,z:99},{x:122,z:99}
];
const cars=[];
const marketOffers=[];
let marketOfferSequence=0;
let marketRestockTimer=0;
function createMarketOffer(template,slot,initial=false){
  const wear=initial?0:Math.round(Math.random()*22);
  const factor=initial?1:(.86+Math.random()*.3);
  const id='market-offer-'+(++marketOfferSequence);
  const price=Math.max(15000,Math.round(template.price*factor/1000)*1000);
  const condition=initial?template.condition:Math.max(28,Math.min(99,template.condition-wear+Math.round(Math.random()*12)));
  const engine=initial?template.engine:Math.max(18,Math.min(100,template.engine-wear+Math.round(Math.random()*16)));
  const bodyCondition=initial?template.bodyCondition:Math.max(18,Math.min(100,template.bodyCondition-wear+Math.round(Math.random()*18)));
  const offer={
    ...template,id,baseId:template.id,price,
    resale:Math.round(template.resale*factor),
    condition,engine,bodyCondition,
    mileage:initial?template.mileage:(Math.round((Number.parseInt(template.mileage,10)||80000)*(1+Math.random()*.55)/1000)*1000).toLocaleString('ru-RU')+' км',
    marketValue:Math.round(template.resale*(1.02+Math.random()*.14)),
    x:slot.x,z:slot.z,slotKey:slot.x+':'+slot.z
  };
  offer.vehicle=null;
  marketOffers.push(offer);
  cars.push(offer);
  return offer;
}
function restockMarket(target=marketSlots.length,announce=false){
  const freeSlots=marketSlots.filter(slot=>!marketOffers.some(item=>item.slotKey===slot.x+':'+slot.z));
  while(marketOffers.length<target&&freeSlots.length){
    const economyCount=marketOffers.filter(item=>item.category==='Эконом').length;
    const businessCount=marketOffers.filter(item=>item.category==='Бизнес').length;
    const preferred=economyCount<6?'Эконом':businessCount<6?'Бизнес':null;
    const pool=preferred?carCatalogue.filter(item=>item.category===preferred):carCatalogue;
    const template=pool[Math.floor(Math.random()*pool.length)];
    createMarketOffer(template,freeSlots.shift(),false);
  }
  if(announce)showToast('На авторынок поступили новые автомобили. Загляни на площадку.');
}
function scheduleMarketRestock(){
  clearTimeout(marketRestockTimer);
  const logisticsEfficiency=departmentEfficiency('logistics');
  marketRestockTimer=setTimeout(()=>restockMarket(marketSlots.length,true),Math.max(5000,9000-Math.round(logisticsEfficiency*500)));
}
let marketVisibilityClock=0;
function updateMarketVisibility(dt){
  marketVisibilityClock+=dt;
  if(marketVisibilityClock<.35)return;
  marketVisibilityClock=0;
  const p=playerPosition();
  for(const offer of marketOffers){
    const dx=offer.x-p.x,dz=offer.z-p.z;
    const near=dx*dx+dz*dz<82*82;
    if(near&&!offer.vehicle){
      offer.vehicle=makeCar(offer);
      offer.vehicle.position.set(offer.x,.15,offer.z);
      scene.add(offer.vehicle);
    }
    if(offer.vehicle)offer.vehicle.visible=near;
  }
}
for(let i=0;i<marketSlots.length;i++)createMarketOffer(carCatalogue[i%carCatalogue.length],marketSlots[i],i<carCatalogue.length);
let marketCar=null;

const humanPalettes=[
  {jacket:0x365c50,shirt:0xd9ded8,pants:0x27343b,skin:0xc99a7c,hair:0x30251f,shoes:0x171d20},
  {jacket:0x344c70,shirt:0xd8dedf,pants:0x263344,skin:0xe1b999,hair:0x59402d,shoes:0x171c22},
  {jacket:0x75483b,shirt:0xe6d6c6,pants:0x303238,skin:0xa96f52,hair:0x211c1a,shoes:0x29211e},
  {jacket:0x4c5860,shirt:0xe5e8e4,pants:0x343b43,skin:0xd7a883,hair:0x473b32,shoes:0x171d20},
  {jacket:0x6a6b45,shirt:0xe4ddc9,pants:0x31352c,skin:0x8e5e46,hair:0x211a17,shoes:0x171b1c},
  {jacket:0x553d65,shirt:0xe5dce9,pants:0x2d2b37,skin:0xf0c7a6,hair:0x4c2b26,shoes:0x1b1820}
];
const humanMats=new Map();
function humanMaterial(color,roughness=.82,metalness=0){
  const key=[color,roughness,metalness].join(':');
  if(!humanMats.has(key))humanMats.set(key,new THREE.MeshStandardMaterial({color,roughness,metalness}));
  return humanMats.get(key);
}
function makeHumanMesh(parent,geometry,material,x,y,z,sx=1,sy=1,sz=1){
  const mesh=new THREE.Mesh(geometry,material);
  mesh.position.set(x,y,z);mesh.scale.set(sx,sy,sz);mesh.castShadow=true;mesh.receiveShadow=true;parent.add(mesh);return mesh;
}

let characterGltfPromise=null;
function getCharacterGltf(){
  if(!characterGltfPromise){
    const assetBase=new URL('./assets/',import.meta.url).href;
    characterGltfPromise=gltfLoader.loadAsync(new URL('player-man-flannel.glb',assetBase).href);
  }
  return characterGltfPromise;
}
function attachAnimatedCharacter(group,displayName='',withLabel=false){
  const task=getCharacterGltf().then(gltf=>{
    if(!group)return;
    const model=cloneSkeleton(gltf.scene);
    // Evaluate the cloned skeleton in world space before normalising; stale GLTF
    // matrices can otherwise make the character render at a fraction of its size.
    model.scale.set(1,1,1);
    model.position.set(0,0,0);
    model.updateWorldMatrix(true,true);
    const sourceBounds=new THREE.Box3().setFromObject(model,true);
    const sourceSize=sourceBounds.getSize(new THREE.Vector3());
    const targetHeight=1.82;
    const scale=targetHeight/Math.max(.001,sourceSize.y);
    model.scale.setScalar(scale);
    model.updateWorldMatrix(true,true);
    const scaledBounds=new THREE.Box3().setFromObject(model,true);
    const actualHeight=scaledBounds.getSize(new THREE.Vector3()).y;
    if(actualHeight>.001){
      model.scale.multiplyScalar(targetHeight/actualHeight);
      model.updateWorldMatrix(true,true);
    }
    const finalBounds=new THREE.Box3().setFromObject(model,true);
    const centre=finalBounds.getCenter(new THREE.Vector3());
    model.position.x-=centre.x;
    model.position.y-=finalBounds.min.y;
    model.position.z-=centre.z;
    model.updateWorldMatrix(true,true);
    console.info('Player character world height:',new THREE.Box3().setFromObject(model,true).getSize(new THREE.Vector3()).y.toFixed(2),'m');
    // Source model faces +Z; this game character faces -Z at yaw=0.
    model.rotation.y=Math.PI;
    model.traverse(node=>{
      if(node.isMesh){node.castShadow=true;node.receiveShadow=true;node.frustumCulled=false;}
    });
    for(const child of [...group.children])group.remove(child);
    group.add(model);
    const mixer=new THREE.AnimationMixer(model);
    const clipFor=(pattern)=>gltf.animations.find(clip=>pattern.test(clip.name));
    const clips={
      idle:clipFor(/^idle$/i),
      walk:clipFor(/^walk$/i),
      run:clipFor(/^run$/i)
    };
    const actions={};
    for(const [name,clip] of Object.entries(clips)){
      if(clip)actions[name]=mixer.clipAction(clip);
    }
    const start=actions.idle||actions.walk||actions.run;
    if(start)start.play();
    group.userData={
      ...(group.userData||{}),
      legs:[],arms:[],mixer,actions,currentAction:start===actions.walk?'walk':start===actions.run?'run':'idle',
      modelReady:true,model
    };
    if(withLabel&&displayName){
      const label=new THREE.Sprite(new THREE.SpriteMaterial({map:remoteNameTexture(displayName),transparent:true,depthWrite:false}));
      label.position.y=2.02;label.scale.set(3.2,.72,1);group.add(label);group.userData.nameplate=label;
    }
  }).catch(error=>console.warn('Animated player model could not be loaded:',error));
  pendingAssetLoads.push(task);
}

function createHumanoidRig(variant=0,displayName='',withLabel=false){
  const palette=humanPalettes[Math.abs(variant)%humanPalettes.length];
  const jacket=humanMaterial(palette.jacket),shirtMaterial=humanMaterial(palette.shirt),trousers=humanMaterial(palette.pants);
  const skinTone=humanMaterial(palette.skin),hairMaterial=humanMaterial(palette.hair),shoeMaterial=humanMaterial(palette.shoes,.62,.08);
  const group=new THREE.Group();
  makeHumanMesh(group,new THREE.CapsuleGeometry(.285,.55,6,14),jacket,0,1.25,0,1.06,1.08,.82);
  makeHumanMesh(group,new THREE.SphereGeometry(.22,18,14),jacket,0,.91,0,1.18,.78,.82);
  makeHumanMesh(group,new THREE.CapsuleGeometry(.105,.18,4,10),skinTone,0,1.65,0,1,1,.95);
  makeHumanMesh(group,new THREE.SphereGeometry(.225,24,18),skinTone,0,1.91,-.005,1,1.13,.91);
  makeHumanMesh(group,new THREE.SphereGeometry(.238,20,14),hairMaterial,0,2.085,.025,1.02,.34,1.0);
  makeHumanMesh(group,new THREE.SphereGeometry(.12,14,10),hairMaterial,0,1.91,.16,1.25,1.08,.8);
  for(const side of [-1,1]){
    makeHumanMesh(group,new THREE.SphereGeometry(.052,12,10),skinTone,side*.22,1.9,0,.82,1.25,.78);
    makeHumanMesh(group,new THREE.SphereGeometry(.031,12,8),humanMaterial(0x20201d),side*.085,1.95,-.202,.86,.8,.42);
    makeHumanMesh(group,new THREE.BoxGeometry(.09,.025,.025),hairMaterial,side*.084,2.015,-.198,1,1,1);
    makeHumanMesh(group,new THREE.SphereGeometry(.018,10,8),humanMaterial(0xf4eee5),side*.085,1.955,-.218,.9,.9,.5);
  }
  makeHumanMesh(group,new THREE.SphereGeometry(.043,12,10),skinTone,0,1.855,-.215,.8,1,.95);
  makeHumanMesh(group,new THREE.BoxGeometry(.07,.018,.018),humanMaterial(0x754b45),0,1.79,-.205,1,1,1);
  makeHumanMesh(group,new THREE.BoxGeometry(.26,.045,.055),humanMaterial(0x222b30),0,1.005,-.236,1,1,1);
  // Visible jacket seams, collar and pockets.
  makeHumanMesh(group,new THREE.BoxGeometry(.075,.52,.025),humanMaterial(0xc4c9bd,.55,.18),0,1.29,-.238);
  makeHumanMesh(group,new THREE.BoxGeometry(.16,.11,.035),shirtMaterial,-.13,1.48,-.245);
  makeHumanMesh(group,new THREE.BoxGeometry(.16,.11,.035),shirtMaterial,.13,1.48,-.245);
  const legs=[];
  for(const x of [-.145,.145]){
    const leg=new THREE.Group();leg.position.set(x,.84,0);group.add(leg);
    makeHumanMesh(leg,new THREE.CapsuleGeometry(.12,.36,5,10),trousers,0,-.2,0,1,1.04,.94);
    makeHumanMesh(leg,new THREE.SphereGeometry(.115,14,10),trousers,0,-.44,0,1,1,.96);
    makeHumanMesh(leg,new THREE.CapsuleGeometry(.083,.36,5,10),trousers,0,-.66,0,1,1.05,.94);
    makeHumanMesh(leg,new THREE.BoxGeometry(.22,.15,.4),shoeMaterial,0,-.91,-.105,1,1,1);
    makeHumanMesh(leg,new THREE.BoxGeometry(.22,.045,.21),humanMaterial(0x727977,.55,.12),0,-.97,-.13);
    legs.push(leg);
  }
  const arms=[];
  for(const x of [-.365,.365]){
    const arm=new THREE.Group();arm.position.set(x,1.45,0);group.add(arm);
    makeHumanMesh(arm,new THREE.SphereGeometry(.16,14,10),jacket,0,0,0,1,1,.95);
    makeHumanMesh(arm,new THREE.CapsuleGeometry(.085,.29,5,10),jacket,0,-.2,0,1,1.06,1);
    makeHumanMesh(arm,new THREE.SphereGeometry(.09,12,10),jacket,0,-.42,0,1,1,1);
    makeHumanMesh(arm,new THREE.CapsuleGeometry(.072,.25,5,10),jacket,0,-.57,0,1,1.06,1);
    makeHumanMesh(arm,new THREE.SphereGeometry(.075,12,10),skinTone,0,-.76,-.005,1,1.1,.9);
    arms.push(arm);
  }
  if(variant%3===1){
    makeHumanMesh(group,new THREE.BoxGeometry(.36,.43,.13),humanMaterial(0x252b30),0,1.13,.29);
    makeHumanMesh(group,new THREE.BoxGeometry(.39,.045,.14),humanMaterial(0x8b9b9b,.65,.1),0,1.35,.3);
  }else if(variant%3===2){
    makeHumanMesh(group,new THREE.CylinderGeometry(.25,.28,.09,18),humanMaterial(0x2d3334),0,2.12,0);
    makeHumanMesh(group,new THREE.CylinderGeometry(.18,.18,.12,18),hairMaterial,0,2.19,0);
  }
  if(withLabel&&displayName){
    const label=new THREE.Sprite(new THREE.SpriteMaterial({map:remoteNameTexture(displayName),transparent:true,depthWrite:false}));
    label.position.y=2.75;label.scale.set(4.6,1,1);group.add(label);
  }
  group.userData={legs,arms,walkPhase:Math.random()*Math.PI*2,moving:false};
  attachAnimatedCharacter(group,displayName,withLabel);
  return group;
}
function animateHumanoid(group,dt,moving,running=false){
  if(!group?.userData)return;
  const data=group.userData;
  if(data.mixer&&data.modelReady){
    const desired=moving?(running?'run':'walk'):'idle';
    const next=data.actions?.[desired]||data.actions?.[moving?'walk':'idle']||data.actions?.run;
    const current=data.actions?.[data.currentAction];
    if(next&&next!==current){
      next.reset().fadeIn(.2).play();
      if(current)current.fadeOut(.2);
      data.currentAction=desired;
    }
    data.mixer.update(dt);
    return;
  }
  if(!data.legs?.length||!data.arms?.length)return;
  data.walkPhase+=dt*(moving?9:5);
  const swing=moving?Math.sin(data.walkPhase)*.48:0;
  data.legs[0].rotation.x=THREE.MathUtils.damp(data.legs[0].rotation.x,swing,10,dt);
  data.legs[1].rotation.x=THREE.MathUtils.damp(data.legs[1].rotation.x,-swing,10,dt);
  data.arms[0].rotation.x=THREE.MathUtils.damp(data.arms[0].rotation.x,-swing*.72,9,dt);
  data.arms[1].rotation.x=THREE.MathUtils.damp(data.arms[1].rotation.x,swing*.72,9,dt);
}
const player=createHumanoidRig(0);scene.add(player);
const legs=player.userData.legs,armL=player.userData.arms[0],armR=player.userData.arms[1];
const skin=humanMaterial(0xc99a7c);
function setPlayerNameplate(name){
  const texture=remoteNameTexture(name||'Cobalt');
  if(player.userData.nameplate){
    const oldMap=player.userData.nameplate.material.map;
    player.userData.nameplate.material.map=texture;
    player.userData.nameplate.material.needsUpdate=true;
    oldMap?.dispose?.();
  }else{
    const label=new THREE.Sprite(new THREE.SpriteMaterial({map:texture,transparent:true,depthWrite:false}));
    label.position.y=2.85;label.scale.set(4.8,1.05,1);
    player.add(label);player.userData.nameplate=label;
  }
}
player.position.set(-54,.1,-18.5);

const markers=[];
function marker(type,x,z,label,color=0xc8ed78,slot=null,marketCategory=null){
  const g=new THREE.Group();g.position.set(x,0,z);scene.add(g);
  const tagCanvas=document.createElement('canvas');tagCanvas.width=512;tagCanvas.height=96;const tagCtx=tagCanvas.getContext('2d');tagCtx.fillStyle='rgba(12,21,24,.82)';tagCtx.roundRect(4,4,504,88,22);tagCtx.fill();tagCtx.fillStyle='#f0f4eb';tagCtx.font='700 36px Manrope,Arial';tagCtx.textAlign='center';tagCtx.textBaseline='middle';tagCtx.fillText(label,256,50);const tagTexture=new THREE.CanvasTexture(tagCanvas);tagTexture.colorSpace=THREE.SRGBColorSpace;const tag=new THREE.Sprite(new THREE.SpriteMaterial({map:tagTexture,transparent:true,depthWrite:false}));tag.position.y=3.55;tag.scale.set(6.7,1.25,1);g.add(tag);
  const ring=new THREE.Mesh(new THREE.TorusGeometry(1.55,.055,8,36),new THREE.MeshBasicMaterial({color,transparent:true,opacity:.78}));ring.rotation.x=Math.PI/2;ring.position.y=.12;g.add(ring);
  const beam=new THREE.Mesh(new THREE.CylinderGeometry(.025,.025,2.6,8),new THREE.MeshBasicMaterial({color,transparent:true,opacity:.35}));beam.position.y=1.4;g.add(beam);
  markers.push({type,position:g.position,label,slot,marketCategory});
}
for(const [index,hall] of marketHalls.entries())marker('market',hall.x,87,'Авторынок '+hall.category.toUpperCase()+' · '+(index+1),0xc8ed78,null,hall.category);
marker('auction',153,87,'Автомобильный аукцион',0x8bc4e0);
for(const site of serviceSites)marker('workshop',site.bay.x,site.bay.z,'Автосервис · '+site.slot,0xf2a76e,site.slot);
marker('junkyard',4.5,115,'Приёмщик Борис · торги за авто',0xf2a76e);
for(const layout of dealershipLayouts){
  marker('laptop',layout.x+2,layout.spawnZ,'Ноутбук · салон №'+layout.slot,0xc8ed78,layout.slot);
  marker('customer',layout.x+7,layout.spawnZ,'Покупатель',0xf2a76e,layout.slot);
}

const keys={};let yaw=0,pitch=.24,locked=false,nearby=null,toastTimer=0,clock=new THREE.Clock(),walkTime=0;
function showToast(message){
  toastEl.textContent=message;toastEl.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>toastEl.classList.remove('show'),2500);
}
function setObjective(text){objectiveEl.textContent=text;}
const companyLevelThresholds=(()=>{
  // Preserve all existing milestones through level six; continue progression to level 100.
  const values=[0,250,650,1250,2050,3100];
  for(let targetLevel=7;targetLevel<=100;targetLevel++){
    const nextRequirement=1000+(targetLevel-7)*60;
    values.push(values[values.length-1]+nextRequirement);
  }
  return values;
})();
const companyLevelNames=(()=>{
  const legacy=['Старт','Новая вывеска','Шоурум','Автоцентр','Премиум','Флагман'];
  const eras=['Расширение','Городской дилер','Премиум-дилер','Дилерская сеть','Региональный бренд','Федеральная сеть','Автомобильная группа','Международный холдинг','Мировой бренд','Легенда автобизнеса'];
  return Array.from({length:100},(_,index)=>{
    const level=index+1;
    if(level<=legacy.length)return legacy[index];
    const era=Math.min(9,Math.floor((level-1)/10));
    const step=level%10||10;
    return eras[era]+' · '+step+'/10';
  });
})();
const companyMilestones=[
  {level:10,title:'Второй этаж и крытая парковка',description:'Новый этаж шоурума и десять парковочных мест.'},
  {level:20,title:'VIP-крыло',description:'Расширение клиентской зоны и двадцать парковочных мест.'},
  {level:30,title:'Премиум-галерея',description:'Дополнительная стеклянная галерея и тридцать мест.'},
  {level:40,title:'VIP Lounge',description:'Выделенная зона VIP-клиентов и сорок мест.'},
  {level:50,title:'Корпоративная колоннада',description:'Монументальный вход и пятьдесят мест.'},
  {level:60,title:'Второй выставочный блок',description:'Дополнительный выставочный этаж и шестьдесят мест.'},
  {level:70,title:'Архитектурная подсветка',description:'Новая верхняя линия фасада и семьдесят мест.'},
  {level:80,title:'Автомобильная группа',description:'Корпоративный верхний фасад и восемьдесят мест.'},
  {level:90,title:'Флагманская колоннада',description:'Увеличенная входная группа и девяносто мест.'},
  {level:100,title:'DFA Aura Flagship',description:'Максимальный размер здания и сто гаражных мест.'}
];
function levelFromExperience(xp){
  let level=1;
  for(let i=1;i<companyLevelThresholds.length;i++)if(xp>=companyLevelThresholds[i])level=i+1;
  return level;
}
function refreshCompanyLevel(announce=true){
  const previous=Number(state.companyLevel)||1;
  const xp=Math.max(0,Number(state.companyXp)||0);
  const next=levelFromExperience(xp);
  state.companyLevel=next;
  state.dealershipLevel=next;
  applyDealershipLevel(next);
  if(announce&&next>previous){
    const unlocked=companyMilestones.filter(item=>item.level>previous&&item.level<=next);
    const milestoneText=unlocked.length?' Веха открыта: '+unlocked.map(item=>item.level+' ур. · '+item.title).join(', ')+'.':'';
    showToast('Новый уровень '+next+' / 100 · '+companyLevelNames[next-1]+'. Открыто гаражных мест: '+next+'.'+milestoneText);
  }
}
function awardCompanyXp(amount,announce=true){
  state.companyXp=Math.max(0,(Number(state.companyXp)||0)+Math.max(0,Number(amount)||0));
  refreshCompanyLevel(announce);
  save();
  updateHud();
}
function updateHud(){
  cashEl.textContent=money(state.cash);
  document.getElementById('reputation').textContent=state.reputation<3?'Новичок':state.reputation<8?'Знаток рынка':'Автоделец';
  const level=state.companyLevel||1,xp=Number(state.companyXp)||0;
  const levelEl=document.getElementById('company-level');
  const xpEl=document.getElementById('company-xp');
  const xpBar=document.getElementById('company-xp-bar');
  if(levelEl)levelEl.textContent='УРОВЕНЬ '+level+' · '+(companyLevelNames[level-1]||'Флагман');
  if(level>=companyLevelThresholds.length){
    if(xpEl)xpEl.textContent='МАКСИМАЛЬНЫЙ УРОВЕНЬ';
    if(xpBar)xpBar.style.width='100%';
  }else{
    const base=companyLevelThresholds[level-1],next=companyLevelThresholds[level];
    if(xpEl)xpEl.textContent=(xp-base)+' / '+(next-base)+' XP';
    if(xpBar)xpBar.style.width=(Math.max(0,Math.min(100,(xp-base)/(next-base)*100)))+'%';
  }
  const milestoneEl=document.getElementById('company-next-milestone');
  const nextMilestone=companyMilestones.find(item=>item.level>level);
  if(milestoneEl)milestoneEl.textContent=nextMilestone?'Ур. '+nextMilestone.level+': '+nextMilestone.title:'Все 100 уровней пройдены';
  const garageCount=document.getElementById('garage-count');
  const garageCapacity=Math.max(1,Math.min(100,Number(state.companyLevel)||1));
  if(garageCount)garageCount.textContent=(state.ownedCars||[]).length+'/'+garageCapacity;
  const staffCount=document.getElementById('staff-count');
  if(staffCount)staffCount.textContent=String((state.staff||[]).length);
  if(state.inVehicle&&state.currentVehicle){
    vehicleHud.classList.remove('hidden');
    const speed=Math.round(Math.abs(state.currentVehicle.userData.speed||0)*3.6);
    document.getElementById('speed').textContent=String(speed);
    document.getElementById('condition').textContent=Math.round(state.carCondition)+'%';
    document.getElementById('gear').textContent=speed>2?'D':'N';
  }else vehicleHud.classList.add('hidden');
  if(!state.carOwned&&!state.carSold)setObjective('Найди первый автомобиль на авторынке');
  else if(state.carOwned&&!state.carListed&&state.activeVehicleData?.repairRequired)setObjective('Обязательно восстанови аварийный автомобиль в автосервисе');
  else if(state.carOwned&&!state.carListed&&state.carCondition<90)setObjective('Восстанови автомобиль в автосервисе');
  else if(state.carOwned&&!state.carListed)setObjective('Припаркуйся у салона и выставь машину на ноутбуке');
  else if(state.carListed&&!state.customerReady)setObjective('Покупатель уже ищет твоё объявление. Подожди немного');
  else if(state.customerReady)setObjective('Поговори с покупателем у входа в салон');
  else if(state.carSold)setObjective('Первая сделка закрыта! Ищи следующую выгодную машину');
}
const staffDepartments=[
  {id:'procurement',name:'Закупки',desc:'Ищут выгодные автомобили и улучшают условия закупки.'},
  {id:'sales',name:'Продажи',desc:'Ведут переговоры с покупателями и повышают итоговую цену сделки.'},
  {id:'service',name:'Автосервис',desc:'Снижают стоимость ремонта и повышают качество восстановления.'},
  {id:'finance',name:'Финансы',desc:'Оптимизируют расходы компании и стоимость размещения объявлений.'},
  {id:'logistics',name:'Логистика',desc:'Ускоряют доставку автомобилей и обновление авторынков.'}
];
const staffLevelThresholds=[0,100,260,480,760,1100];
function historyDate(value){
  if(!value)return '—';
  const date=new Date(value);
  return Number.isNaN(date.getTime())?'—':date.toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'});
}
function renderVehicleHistoryView(history,stats){
  const rows=(Array.isArray(history)?history:[]).slice().sort((a,b)=>
    (Date.parse(b.purchasedAt)||0)-(Date.parse(a.purchasedAt)||0));
  const bought=Number(stats?.bought)||rows.length;
  const sold=Number(stats?.sold)||rows.filter(item=>item.soldAt).length;
  const active=Number(stats?.active)||rows.filter(item=>!item.soldAt).length;
  const profit=Number(stats?.profit)||rows.reduce((sum,item)=>sum+(item.soldAt?Number(item.profit)||0:0),0);
  const body=rows.length?rows.map(item=>{
    const repair=Number(item.repairSpent);
    const purchase=item.purchasePrice==null?'—':money(item.purchasePrice);
    const sale=item.salePrice==null?'—':money(item.salePrice);
    const profitText=item.profit==null?'—':(Number(item.profit)>=0?'+':'−')+money(Math.abs(Number(item.profit)));
    const status=item.soldAt?'ПРОДАН':'В АВТОПАРКЕ';
    return '<article class="staff-history-row"><div class="staff-history-title"><strong>'+escapeStaffText(item.model||'Автомобиль')+'</strong><span class="'+(item.soldAt?'sold':'active')+'">'+status+'</span></div><div class="staff-history-grid"><div><small>КУПИЛИ</small><strong>'+purchase+'</strong><time>'+historyDate(item.purchasedAt)+'</time></div><div><small>РЕМОНТ</small><strong>'+(item.repairSpent==null?'—':money(repair))+'</strong></div><div><small>ПРОДАЛИ</small><strong>'+sale+'</strong><time>'+historyDate(item.soldAt)+'</time></div><div><small>ПРИБЫЛЬ</small><strong class="'+(Number(item.profit)>=0?'profit-positive':'profit-negative')+'">'+profitText+'</strong></div></div></article>';
  }).join(''):'<div class="staff-empty">История пока пустая. После первой покупки компании здесь появятся цена и дата покупки, ремонт и результат продажи.</div>';
  return '<div class="staff-history-screen"><div class="staff-history-toolbar"><button type="button" class="btn secondary" data-history-back>← НАЗАД К ПЕРСОНАЛУ</button><span>АРХИВ ПОКУПОК И ПРОДАЖ КОМПАНИИ</span></div><div class="staff-history-summary"><div><small>КУПЛЕНО</small><strong>'+bought+'</strong></div><div><small>ПРОДАНО</small><strong>'+sold+'</strong></div><div><small>В АВТОПАРКЕ</small><strong>'+active+'</strong></div><div><small>ЧИСТАЯ ПРИБЫЛЬ</small><strong class="'+(profit>=0?'profit-positive':'profit-negative')+'">'+money(profit)+'</strong></div></div><div class="staff-history-list">'+body+'</div></div>';
}
function renderStaffActivity(){
  const entries=Array.isArray(state.staffLog)?state.staffLog.slice(0,8):[];
  if(!entries.length)return '<div class="staff-empty">Пока нет операций. Когда отдел закупок найдёт выгодный автомобиль, здесь появится отчёт.</div>';
  return entries.map(item=>{
    const time=item.at?new Date(item.at).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'}):'';
    const color=item.type==='sale'?'#c8ed78':item.type==='repair'?'#8bc4e0':item.type==='purchase'?'#edb777':'#aab7b0';
    const result=item.type==='sale'?(Number(item.profit)>=0?'Прибыль ':'Убыток ')+money(Math.abs(Number(item.profit)||0)):item.amount?money(item.amount):'';
    return '<div class="staff-log-entry"><time>'+time+'</time><span class="staff-log-dot" style="background:'+color+'"></span><div><strong>'+escapeStaffText(item.text||'Операция завершена')+'</strong>'+(result?'<small>'+result+'</small>':'')+'</div></div>';
  }).join('');
}
function renderActivityFeed(){
  const root=document.getElementById('activity-feed');
  if(!root)return;
  const phone=root.closest('.activity-phone');
  const entries=(Array.isArray(state.staffLog)?state.staffLog:[]).slice(0,6);
  if(phone)phone.classList.toggle('has-notifications',entries.length>0);
  const existing=new Map(Array.from(root.children).map(node=>[node.dataset.activityId,node]));
  entries.forEach((item,index)=>{
    const id=String(item.id||[item.at,item.type,item.text].join(':'));
    const kind=item.type==='sale'?'sale':item.type==='purchase'?'purchase':item.type==='service-departure'?'service-departure':item.type==='repair'?'repair':'info';
    const label=item.type==='sale'?'ПРОДАЖА':item.type==='purchase'?'ПОКУПКА':item.type==='service-departure'?'АВТОСЕРВИС':item.type==='repair'?'РЕМОНТ':item.type==='return'?'ВОЗВРАТ':'КОМАНДА';
    const time=item.at?new Date(item.at).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'}):'';
    const detail=item.type==='sale'?'Продажа: '+money(item.amount||0)+' · '+(Number(item.profit)>=0?'заработали ':'убыток ')+money(Math.abs(Number(item.profit)||0)):item.type==='purchase'?'Купили автомобиль за '+money(item.amount||0):item.type==='repair'?'Ремонт: '+money(item.amount||0):item.type==='service-departure'?'Автомобиль отправился в сервис':'';
    const markup='<div><strong>'+label+' · '+escapeStaffText(item.text||'Операция завершена')+'</strong><small>'+time+(detail?' · '+detail:'')+'</small></div>';
    let node=existing.get(id);
    if(node)existing.delete(id);
    else{
      node=document.createElement('article');
      node.dataset.activityId=id;
    }
    node.className='activity-item '+kind;
    if(node.dataset.activityMarkup!==markup){
      node.innerHTML=markup;
      node.dataset.activityMarkup=markup;
    }
    const current=root.children[index];
    if(current!==node)root.insertBefore(node,current||null);
  });
  existing.forEach(node=>node.remove());
}
const staffNames=['Александр','Дмитрий','Максим','Артём','Илья','Кирилл','Никита','Роман','Михаил','Сергей','Егор','Павел','Тимур','Владимир','Антон','Виктор','Андрей','Денис'];
const staffSurnames=['Орлов','Соколов','Волков','Морозов','Крылов','Белов','Фомин','Громов','Лебедев','Зайцев','Медведев','Комаров','Ершов','Никитин'];
const staffTraits=['Сильный переговорщик','Внимательный аналитик','Опытный механик','Организатор процессов','Эксперт по рынку','Быстро обучается'];
function staffLevel(xp){
  let level=1;
  for(let i=1;i<staffLevelThresholds.length;i++)if(Number(xp||0)>=staffLevelThresholds[i])level=i+1;
  return level;
}
function departmentName(id){return staffDepartments.find(item=>item.id===id)?.name||'Не назначен';}
function departmentEfficiency(id){
  return Math.min(6,(state.staff||[]).filter(e=>e.department===id).reduce((sum,e)=>{
    const level=staffLevel(e.xp);
    return sum+.28*level+.22*(Number(e.skill)||1)+(e.isHead ? .7 : 0);
  },0));
}
function normalizeStaffRoster(){
  const ids=new Set(staffDepartments.map(d=>d.id));
  // Do not truncate existing staff when service capacity expands.
  state.staff=(Array.isArray(state.staff)?state.staff:[]).slice(0,30).map((e,i)=>({
    id:String(e.id||('staff-'+i)),
    name:String(e.name||'Сотрудник'),
    department:ids.has(e.department)?e.department:'sales',
    xp:Math.max(0,Math.min(100000,Number(e.xp)||0)),
    skill:Math.max(1,Math.min(3,Number(e.skill)||1)),
    isHead:!!e.isHead,
    trait:String(e.trait||'Универсальный специалист')
  }));
  // A department can have only one manager.
  for(const dep of ids){
    let seen=false;
    for(const employee of state.staff.filter(e=>e.department===dep)){
      if(employee.isHead){if(seen)employee.isHead=false;else seen=true;}
    }
  }
}
function awardStaffDepartmentXp(department,amount){
  const team=(state.staff||[]).filter(e=>e.department===department);
  if(!team.length)return;
  for(const employee of team){
    const oldLevel=staffLevel(employee.xp);
    employee.xp+=Math.round(amount*(employee.isHead?1.2:1));
    const newLevel=staffLevel(employee.xp);
    if(newLevel>oldLevel)showToast(employee.name+' повысил квалификацию до '+newLevel+'-го уровня.');
  }
  save();
}
function escapeStaffText(value){
  return String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}
function staffOptions(selected){
  return staffDepartments.map(dep=>'<option value="'+dep.id+'" '+(dep.id===selected?'selected':'')+'>'+dep.name+'</option>').join('');
}
function openPersonnel(){
  normalizeStaffRoster();
  const candidates=Array.from({length:5},(_,i)=>({
    id:'candidate-'+i,
    name:staffNames[Math.floor(Math.random()*staffNames.length)]+' '+staffSurnames[Math.floor(Math.random()*staffSurnames.length)],
    skill:1+Math.floor(Math.random()*3),
    trait:staffTraits[Math.floor(Math.random()*staffTraits.length)],
    department:(!state.staff.some(e=>e.department==='procurement')&&i===0)?'procurement':staffDepartments[Math.floor(Math.random()*staffDepartments.length)].id,
    cost:8000+Math.floor(Math.random()*5)*2500
  }));
  const body='<div id="personnel-content"></div>';
  const m=modal('Управление персоналом','Нанимай специалистов, назначай руководителей отделов и обучай команду. Сотрудники получают опыт за реальные действия компании.',body);
  const root=m.panel.querySelector('#personnel-content');
  let showingVehicleHistory=false;
  function showVehicleHistory(){
    showingVehicleHistory=true;
    root.innerHTML=renderVehicleHistoryView(state.staffVehicleHistory||[],{});
    const back=root.querySelector('[data-history-back]');
    if(back)back.onclick=()=>{showingVehicleHistory=false;render();};
    apiRequest('/staff/history').then(result=>{
      state.staffVehicleHistory=Array.isArray(result.history)?result.history:[];
      try{localStorage.setItem(SAVE_KEY,JSON.stringify(savedState()));}catch{}
      if(!showingVehicleHistory||!m.panel.isConnected)return;
      root.innerHTML=renderVehicleHistoryView(state.staffVehicleHistory,result.stats||{});
      const backButton=root.querySelector('[data-history-back]');
      if(backButton)backButton.onclick=()=>{showingVehicleHistory=false;render();};
    }).catch(error=>{
      const note=document.createElement('div');note.className='notice';note.textContent='Не удалось загрузить историю: '+error.message;
      root.querySelector('.staff-history-screen')?.appendChild(note);
    });
  }
  function render(){
    if(showingVehicleHistory)return;
    const leaders=state.staff.filter(e=>e.isHead).length;
    const totalEfficiency=staffDepartments.reduce((sum,dep)=>sum+departmentEfficiency(dep.id),0);
    const serviceStaff=Number(state.serviceEmployeeSlots)||4;
    const serviceTools=Number(state.serviceToolLevel)||1;
    const serviceLifts=Number(state.serviceLiftCount)||1;
    const totalStaffCapacity=16+serviceStaff;
    const header='<div class="personnel-summary"><div><small>СОТРУДНИКИ</small><strong>'+state.staff.length+' / '+totalStaffCapacity+'</strong></div><div><small>РУКОВОДИТЕЛИ</small><strong>'+leaders+' / 5</strong></div><div><small>ЭФФЕКТИВНОСТЬ</small><strong>'+totalEfficiency.toFixed(1)+' ед.</strong></div></div><div class="personnel-history-action"><div><strong>ИСТОРИЯ АВТОМОБИЛЕЙ</strong><small>Покупки, стоимость ремонта, продажи и прибыль</small></div><button class="btn secondary" type="button" data-open-vehicle-history>ОТКРЫТЬ ИСТОРИЮ · '+(Array.isArray(state.staffVehicleHistory)?state.staffVehicleHistory.length:0)+'</button></div>';
    const automationPanel='<div class="personnel-section-title"><h3>АВТОНОМНАЯ РАБОТА</h3><span>Сервер выполняет поручения постоянно</span></div><div class="staff-automation-grid">'+staffDepartments.map(dep=>{
      const enabled=state.staffAutomation?.[dep.id]!==false;
      const count=state.staff.filter(e=>e.department===dep.id).length;
      return '<div class="staff-automation-row"><div><strong>'+dep.name+'</strong><small>'+(count?count+' сотрудн. · '+(enabled?'работают автоматически':'приостановлено'):'Нужен сотрудник в отделе')+'</small></div><button class="staff-auto-toggle '+(enabled?'active':'')+'" data-toggle-staff="'+dep.id+'" '+(!count?'disabled':'')+'>'+(enabled?'ВКЛ':'ВЫКЛ')+'</button></div>';
    }).join('')+'</div>';
    const activityPanel='<div class="personnel-section-title"><h3>ПОСЛЕДНИЕ ДЕЙСТВИЯ КОМАНДЫ</h3><span>Покупки, ремонт и продажи</span></div><div id="staff-activity-log" class="staff-activity-log">'+renderStaffActivity()+'</div>';
    const budgetPct=clamp(Number(state.staffProcurementBudgetPct)||70,5,100);
    const marginPct=clamp(Number(state.staffTargetMarginPct)||30,5,150);
    const policyPanel='<section class="personnel-policy"><div class="personnel-section-title"><h3>ПРАВИЛА ЗАКУПОК И ПРИБЫЛИ</h3><span>Лимиты компании устанавливаешь ты</span></div><div class="staff-policy-grid">'+
      '<label>Лимит закупок от общего банка, %<input class="field" type="number" min="5" max="100" step="1" value="'+budgetPct+'" data-staff-budget></label>'+
      '<label>Целевая маржа закупки, %<input class="field" type="number" min="5" max="150" step="0.5" value="'+marginPct+'" data-staff-margin></label></div>'+
      '<div class="staff-policy-note">Сейчас в банке '+money(state.cash)+' · лимит закупок около '+money(Number(state.cash||0)*budgetPct/100)+'. Целевая маржа применяется к закупкам; отдел продаж автоматически закрывает любую прибыльную продажу. Убыточные предложения выносятся на согласование.</div>'+
      '<button class="btn" type="button" data-save-staff-policy>СОХРАНИТЬ ПРАВИЛА</button></section>';
    const serviceUpgradePanel='<section class="service-upgrade-panel"><div class="personnel-section-title"><h3>ПРОКАЧКА АВТОСЕРВИСА</h3><span>Штат, инструмент, подъёмники и очередь</span></div>'+
      '<div class="service-upgrade-grid">'+
      '<article class="service-upgrade-card"><small>МЕХАНИКИ</small><strong>'+state.staff.filter(e=>e.department==="service").length+' / '+serviceStaff+'</strong><p>Открой больше мест для механиков. Дополнительные специалисты чаще отправляют машины к подъёмникам и помогают обслуживать очередь.</p><button class="btn" data-service-upgrade="staff" '+(serviceStaff>=10||state.cash<85000*(1+(serviceStaff-4)/2)?'disabled':'')+'>Расширить штат · '+money(85000*(1+(serviceStaff-4)/2))+'</button></article>'+
      '<article class="service-upgrade-card"><small>ИНСТРУМЕНТ</small><strong>УРОВЕНЬ '+serviceTools+' / 5</strong><p>Снижает расходы и повышает качество восстановления. Каждая машина ремонтируется 30 секунд после заезда на подъёмник.</p><button class="btn" data-service-upgrade="tools" '+(serviceTools>=5||state.cash<65000*serviceTools?'disabled':'')+'>Улучшить инструмент · '+money(65000*serviceTools)+'</button></article>'+
      '<article class="service-upgrade-card"><small>ПОДЪЁМНИКИ</small><strong>'+serviceLifts+' / 10</strong><p>Больше машин ремонтируются одновременно. Остальные стоят на десяти отдельных размеченных местах очереди у сервиса.</p><button class="btn" data-service-upgrade="lifts" '+(serviceLifts>=4||state.cash<125000*serviceLifts?'disabled':'')+'>Установить подъёмник · '+money(125000*serviceLifts)+'</button></article>'+
      '</div><div class="service-upgrade-note">У сервиса десять отдельных мест ожидания и десять подъёмников. Каждая машина получает свой номер поста; таймер 30 секунд начинается только после фактического въезда.</div></section>';
    const operatingGuide='<section class="staff-operating-guide"><div class="personnel-section-title"><h3>ИГРОВОЙ ГАЙД · АВТОБИЗНЕС</h3><span>Порядок работы команды</span></div><div class="staff-guide-steps">'+
      '<div><b>01 · ЗАКУПКИ</b><span>Команда выбирает из 35 моделей: серийные Volkswagen, BMW, Mercedes-Benz, Audi, Nissan, Toyota, Ford, Dodge, Bugatti и Koenigsegg, а также оригинальные седаны, внедорожники, электрокары и супер-кары. Учитываются лимит банка и маржа; последние пять покупок не повторяются, пока есть другие выгодные варианты.</span></div>'+
      '<div><b>02 · ДОСТАВКА</b><span>Купленная машина появляется за пределами площадки, едет по дороге и занимает закреплённое свободное место. Слоты не сдвигаются, когда соседняя машина уезжает.</span></div>'+
      '<div><b>03 · ОЧЕРЕДЬ СЕРВИСА</b><span>Механики отправляют автомобиль по дороге в автосервис. Если подъёмники заняты, он паркуется в отдельной очереди и ждёт освобождения места.</span></div>'+
      '<div><b>04 · ПРОКАЧКА</b><span>До десяти подъёмников позволяют одновременно ремонтировать десять машин. Каждой машине назначается отдельный пост; таймер 30 секунд начинается после полного заезда. Десять механиков обслуживают все десять постов.</span></div>'+
      '<div><b>05 · ВОЗВРАТ И ПРОДАЖА</b><span>После ремонта машина выезжает с подъёмника, возвращается по маршруту и доезжает до своего парковочного места. Затем отдел продаж ищет покупателя.</span></div>'+
      '</div><div class="service-upgrade-note">Авторы и лицензии новых моделей: <a href="./ASSET-CREDITS.md" target="_blank" rel="noopener">список атрибуций 3D-моделей</a>.</div></section>';
    const departments=staffDepartments.map(dep=>{
      const team=state.staff.filter(e=>e.department===dep.id);
      const head=team.find(e=>e.isHead);
      const efficiency=departmentEfficiency(dep.id);
      const departmentCapacity=dep.id==='service'?serviceStaff:4;
      const employees=team.length?team.map(employee=>{
        const level=staffLevel(employee.xp);
        const base=staffLevelThresholds[level-1],next=staffLevelThresholds[level]||base;
        const progress=level>=staffLevelThresholds.length?100:Math.max(0,Math.min(100,(employee.xp-base)/(next-base)*100));
        const trainingCost=7000+level*3500;
        const canPromote=level>=3&&(state.companyLevel||1)>=4;
        return '<article class="staff-card"><div class="staff-card-head"><div><div class="eyebrow">'+(employee.isHead?'РУКОВОДИТЕЛЬ ОТДЕЛА':'СПЕЦИАЛИСТ')+' · НАВЫК '+employee.skill+'/3</div><h4>'+escapeStaffText(employee.name)+'</h4><div class="muted">'+escapeStaffText(employee.trait)+'</div></div><strong class="staff-level">УР. '+level+'</strong></div><div class="level-track"><i style="width:'+progress+'%"></i></div><div class="staff-xp">'+(level>=staffLevelThresholds.length?'МАКСИМАЛЬНЫЙ УРОВЕНЬ':employee.xp+' / '+next+' XP')+'</div><label class="staff-select-label">Отдел<select class="field" data-staff-department="'+employee.id+'">'+staffOptions(employee.department)+'</select></label><div class="staff-actions"><button class="btn secondary" data-train-staff="'+employee.id+'" '+(state.cash<trainingCost||level>=staffLevelThresholds.length?'disabled':'')+'>Обучить · '+money(trainingCost)+'</button><button class="btn '+(employee.isHead?'secondary':'')+'" data-head-staff="'+employee.id+'" '+(!employee.isHead&&!canPromote?'disabled':'')+'>'+(employee.isHead?'Снять с должности':'Назначить руководителем')+'</button><button class="btn danger" data-dismiss-staff="'+employee.id+'">Уволить</button></div>'+(employee.isHead?'<div class="staff-bonus">Руководитель получает на 20% больше опыта.</div>':'')+'</article>';
      }).join(''):'<div class="staff-empty">В отделе пока нет сотрудников. Найми специалиста ниже.</div>';
      return '<section class="department-card"><div class="department-head"><div><div class="eyebrow">ОТДЕЛ</div><h3>'+dep.name+' · '+team.length+' / '+departmentCapacity+'</h3><p>'+dep.desc+'</p></div><div class="department-efficiency">'+efficiency.toFixed(1)+'<small>эффект</small></div></div>'+(head?'<div class="department-manager">Руководитель: <strong>'+escapeStaffText(head.name)+'</strong></div>':'<div class="department-manager muted">Руководитель пока не назначен</div>')+employees+'</section>';
    }).join('');
    const candidateCards=candidates.map(candidate=>{
      const candidateLimit=candidate.department==='service'?serviceStaff:4;
      const disabled=state.staff.length>=totalStaffCapacity||state.staff.filter(e=>e.department===candidate.department).length>=candidateLimit||state.cash<candidate.cost;
      return '<article class="staff-candidate"><div><div class="eyebrow">КАНДИДАТ · НАВЫК '+candidate.skill+'/3</div><h4>'+escapeStaffText(candidate.name)+'</h4><div class="muted">'+candidate.trait+'</div></div><label>Назначить в отдел<select class="field" data-candidate-department="'+candidate.id+'">'+staffOptions(candidate.department)+'</select></label><div class="candidate-footer"><strong>'+money(candidate.cost)+'</strong><button class="btn" data-hire-staff="'+candidate.id+'" '+(disabled?'disabled':'')+'>Нанять</button></div></article>';
    }).join('');
    const requirement=(state.companyLevel||1)<3?'<div class="notice">Найм персонала открывается с 3-го уровня компании. Текущий уровень: '+(state.companyLevel||1)+'.</div>':'';
    root.innerHTML=header+requirement+automationPanel+activityPanel+policyPanel+serviceUpgradePanel+operatingGuide+'<div class="personnel-section-title"><h3>ОТДЕЛЫ КОМПАНИИ</h3><span>Назначай по одному руководителю на отдел</span></div>'+departments+'<div class="personnel-section-title"><h3>КАНДИДАТЫ НА НАЙМ</h3><span>Стоимость указана за найм</span></div><div class="staff-candidates">'+candidateCards+'</div><div class="notice">Закупки самостоятельно приобретают машины из бюджета компании. Логистика доставляет их, механики ремонтируют, отдел продаж реализует и зачисляет прибыль. Если отдел пустой или автономия выключена, эта часть работы остановится.</div>';
    root.querySelector('[data-open-vehicle-history]').onclick=showVehicleHistory;
    root.querySelectorAll('[data-toggle-staff]').forEach(button=>button.onclick=async()=>{
      const department=button.dataset.toggleStaff;
      const next=state.staffAutomation?.[department]===false;
      await setStaffAutomation(department,next);
      render();
    });
    root.querySelector('[data-save-staff-policy]').onclick=async()=>{
      const budget=Number(root.querySelector('[data-staff-budget]').value);
      const margin=Number(root.querySelector('[data-staff-margin]').value);
      if(!Number.isFinite(budget)||budget<5||budget>100){
        showToast('Лимит закупок должен быть от 5 до 100%.');return;
      }
      if(!Number.isFinite(margin)||margin<5||margin>150){
        showToast('Минимальная маржа должна быть от 5 до 150%.');return;
      }
      await setStaffPolicy(budget,margin);
      render();
    };
    root.querySelectorAll('[data-service-upgrade]').forEach(button=>button.onclick=async()=>{
      await purchaseServiceUpgrade(button.dataset.serviceUpgrade);
      render();
    });
    root.querySelectorAll('[data-candidate-department]').forEach(select=>select.onchange=()=>{
      const candidate=candidates.find(item=>item.id===select.dataset.candidateDepartment);
      const button=root.querySelector('[data-hire-staff="'+candidate?.id+'"]');
      if(!candidate||!button)return;
      const department=select.value;
      const limit=department==='service'?Number(state.serviceEmployeeSlots)||4:4;
      button.disabled=state.staff.length>=totalStaffCapacity||
        state.staff.filter(employee=>employee.department===department).length>=limit||
        state.cash<candidate.cost;
    });
    root.querySelectorAll('[data-hire-staff]').forEach(button=>button.onclick=async()=>{
      const candidate=candidates.find(item=>item.id===button.dataset.hireStaff);
      if(!candidate)return;
      const select=root.querySelector('[data-candidate-department="'+candidate.id+'"]');
      const department=select?.value||candidate.department;
      button.disabled=true;
      try{
        const result=await apiRequest('/staff/hire',{
          method:'POST',
          body:JSON.stringify({
            name:candidate.name,
            department,
            skill:candidate.skill,
            trait:candidate.trait,
            cost:candidate.cost
          })
        });
        const remote=result.save||{};
        for(const key of ['cash','staff','staffLog','staffInbox','staffVehicleHistory','staffAutomation','staffAutomationNextAt','staffAutoAssignedProcurement','serviceEmployeeSlots','serviceToolLevel','serviceLiftCount','companyXp','companyLevel','dealershipLevel']){
          if(remote[key]!==undefined)state[key]=remote[key];
        }
        state.staffRevision=Math.max(0,Number(result.revision)||state.staffRevision);
        normalizeStaffRoster();
        try{localStorage.setItem(SAVE_KEY,JSON.stringify(savedState()));}catch{}
        updateHud();renderActivityFeed();
        showToast(candidate.name+' принят в отдел «'+departmentName(department)+'». Изменения сохранены на сервере.');
        render();
      }catch(error){
        showToast('Не удалось нанять сотрудника: '+error.message);
        button.disabled=false;
      }
    });
    root.querySelectorAll('[data-train-staff]').forEach(button=>button.onclick=async()=>{
      const employee=state.staff.find(e=>e.id===button.dataset.trainStaff);
      if(!employee)return;
      try{
        const result=await apiRequest('/staff/train',{method:'POST',body:JSON.stringify({employeeId:employee.id})});
        const remote=result.save||{};
        state.cash=Number(remote.cash)||state.cash;
        state.staff=Array.isArray(remote.staff)?remote.staff:state.staff;
        state.staffLog=Array.isArray(remote.staffLog)?remote.staffLog:state.staffLog;
        state.staffRevision=Math.max(0,Number(result.revision)||state.staffRevision);
        normalizeStaffRoster();try{localStorage.setItem(SAVE_KEY,JSON.stringify(savedState()));}catch{}
        updateHud();render();
        showToast(employee.name+' прошёл обучение. Изменения сохранены.');
      }catch(error){showToast('Не удалось обучить сотрудника: '+error.message);}
    });
    root.querySelectorAll('[data-head-staff]').forEach(button=>button.onclick=async()=>{
      const employee=state.staff.find(e=>e.id===button.dataset.headStaff);
      if(!employee)return;
      try{
        const result=await apiRequest('/staff/leader',{method:'POST',body:JSON.stringify({employeeId:employee.id})});
        const remote=result.save||{};
        state.staff=Array.isArray(remote.staff)?remote.staff:state.staff;
        state.staffLog=Array.isArray(remote.staffLog)?remote.staffLog:state.staffLog;
        state.staffRevision=Math.max(0,Number(result.revision)||state.staffRevision);
        normalizeStaffRoster();try{localStorage.setItem(SAVE_KEY,JSON.stringify(savedState()));}catch{}
        const isHead=!!state.staff.find(item=>item.id===employee.id)?.isHead;
        render();showToast(employee.name+(isHead?' назначен руководителем.':' больше не руководитель.')+' Изменения сохранены.');
      }catch(error){showToast('Не удалось изменить должность: '+error.message);}
    });
    root.querySelectorAll('[data-dismiss-staff]').forEach(button=>button.onclick=async()=>{
      await syncStaffOperations();
      const employee=state.staff.find(item=>item.id===button.dataset.dismissStaff);
      if(!employee)return;
      if(!confirm('Уволить '+employee.name+'? Сотрудник покинет компанию, его опыт и должность не сохранятся.'))return;
      try{
        const result=await apiRequest('/staff/dismiss',{method:'POST',body:JSON.stringify({employeeId:employee.id})});
        const remote=result.save||{};
        state.staff=Array.isArray(remote.staff)?remote.staff:[];
        state.staffLog=Array.isArray(remote.staffLog)?remote.staffLog:state.staffLog;
        state.staffInbox=Array.isArray(remote.staffInbox)?remote.staffInbox:state.staffInbox;
        state.staffRevision=Math.max(0,Number(result.revision)||state.staffRevision);
        normalizeStaffRoster();
        try{localStorage.setItem(SAVE_KEY,JSON.stringify(savedState()));}catch{}
        updateHud();renderSmsPanel();render();
        showToast(employee.name+' уволен из компании.');
      }catch(error){showToast('Не удалось уволить сотрудника: '+error.message);}
    });
    root.querySelectorAll('[data-staff-department]').forEach(select=>select.onchange=async()=>{
      const employee=state.staff.find(e=>e.id===select.dataset.staffDepartment);
      if(!employee)return;
      const previousDepartment=employee.department;
      if(select.value===previousDepartment)return;
      select.disabled=true;
      try{
        const result=await apiRequest('/staff/department',{
          method:'POST',body:JSON.stringify({employeeId:employee.id,department:select.value})
        });
        const remote=result.save||{};
        state.staff=Array.isArray(remote.staff)?remote.staff:state.staff;
        state.staffLog=Array.isArray(remote.staffLog)?remote.staffLog:state.staffLog;
        state.staffRevision=Math.max(0,Number(result.revision)||state.staffRevision);
        normalizeStaffRoster();try{localStorage.setItem(SAVE_KEY,JSON.stringify(savedState()));}catch{}
        render();showToast(employee.name+' переведён в отдел «'+departmentName(select.value)+'». Изменения сохранены.');
      }catch(error){showToast('Не удалось перевести сотрудника: '+error.message);render();}
    });
  }
  render();
  const oldClose=m.close;
  let refreshTimer=setInterval(async()=>{
    const changed=await syncStaffOperations();
    if(changed&&m.panel.isConnected){
      if(showingVehicleHistory){
        apiRequest('/staff/history').then(result=>{
          state.staffVehicleHistory=Array.isArray(result.history)?result.history:[];
          if(showingVehicleHistory&&m.panel.isConnected){
            root.innerHTML=renderVehicleHistoryView(state.staffVehicleHistory,result.stats||{});
            const backButton=root.querySelector('[data-history-back]');
            if(backButton)backButton.onclick=()=>{showingVehicleHistory=false;render();};
          }
        }).catch(()=>{});
      }else render();
    }else{
      const log=m.panel.querySelector('#staff-activity-log');
      if(log)log.innerHTML=renderStaffActivity();
    }
  },8000);
  m.close=()=>{clearInterval(refreshTimer);oldClose();};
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

let smsPanelOpen=false;
const archivedBuyerSms=[];
function buyerSmsMessage(from,text){
  if(!activeBuyer)return;
  activeBuyer.messages=Array.isArray(activeBuyer.messages)?activeBuyer.messages:[];
  activeBuyer.messages.push({from,text:String(text||''),at:Date.now()});
  activeBuyer.messages=activeBuyer.messages.slice(-30);
  renderSmsPanel();
}
function archiveBuyerSms(){
  if(!activeBuyer||!Array.isArray(activeBuyer.messages)||!activeBuyer.messages.length)return;
  archivedBuyerSms.unshift({buyerName:activeBuyer.buyerName||'Покупатель',type:activeBuyer.type||'Клиент',messages:activeBuyer.messages.slice(-20)});
  archivedBuyerSms.splice(4);
}
function openSmsPanel(force=false){
  if(force)smsPanelOpen=true;
  renderSmsPanel();
}
async function respondToStaffDeal(dealId,action,amount){
  try{
    const payload={dealId,action};
    if(Number.isFinite(Number(amount)))payload.amount=Number(amount);
    const result=await apiRequest('/staff/deal/respond',{method:'POST',body:JSON.stringify(payload)});
    const remote=result.save||{};
    for(const key of ['cash','ownedCars','totalProfit','sales','companyXp','companyLevel','dealershipLevel','staff','staffLog','staffInbox','staffVehicleHistory','staffAutomation','staffAutomationNextAt','staffProcurementBudgetPct','staffTargetMarginPct','staffProcurementRecentModels','serviceEmployeeSlots','serviceToolLevel','serviceLiftCount']){
      if(remote[key]!==undefined)state[key]=remote[key];
    }
    state.staffRevision=Math.max(0,Number(result.revision)||state.staffRevision);
    refreshCompanyLevel(false);refreshStaffFleetDisplay();updateHud();
    renderActivityFeed();renderSmsPanel();
    try{localStorage.setItem(SAVE_KEY,JSON.stringify(savedState()));}catch{}
    showToast(action==='approve'?'Решение принято. Команда получила ответ.':action==='reject'?'Отказ отправлен. Команда продолжит работу.':'Встречное предложение отправлено.');
  }catch(error){showToast('Не удалось отправить SMS: '+error.message);}
}
function renderSmsPanel(forceOpen=false){
  if(forceOpen)smsPanelOpen=true;
  const panel=document.getElementById('sms-panel');
  const launcher=document.getElementById('sms-launcher');
  const root=document.getElementById('sms-content');
  if(!panel||!launcher||!root)return;
  const staffThreads=(Array.isArray(state.staffInbox)?state.staffInbox:[]).slice().sort((a,b)=>(Number(b.updatedAt)||0)-(Number(a.updatedAt)||0)).slice(0,8);
  const unread=staffThreads.filter(thread=>thread.status==='pending').length+(activeBuyer&&state.customerReady?1:0);
  const badge=document.getElementById('sms-unread-count');
  if(badge){badge.textContent=String(unread);badge.classList.toggle('hidden',unread===0);}
  launcher.classList.toggle('has-unread',unread>0);
  const buyerCard=(buyer,active)=>{
    const messages=(Array.isArray(buyer.messages)?buyer.messages:[]).slice(-8);
    const bubbles=messages.map(message=>{
      const outgoing=message.from==='owner'||message.from==='you';
      const time=message.at?new Date(message.at).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'}):'';
      return '<div class="sms-bubble '+(outgoing?'outgoing':'incoming')+'">'+escapeStaffText(message.text||'')+'<time>'+time+'</time></div>';
    }).join('');
    const margin=state.dealCost>0?((Number(buyer.offer||0)-state.dealCost)/state.dealCost*100):0;
    const actions=active?'<div class="sms-compose"><label>Твоя цена, ₽<input class="field" id="sms-buyer-counter" type="number" step="1000" min="'+Math.max(1000,Number(buyer.offer||0)+1000)+'" max="'+Math.round(state.carPrice*1.3)+'" value="'+Math.max(Number(buyer.offer||0)+1000,Math.round((Number(state.carPrice)||0)*.98/1000)*1000)+'"></label><div class="sms-actions"><button class="btn" data-buyer-accept>Принять '+money(buyer.offer||0)+'</button><button class="btn orange" data-buyer-counter>Торговаться</button><button class="btn secondary" data-buyer-refuse>Отказать</button></div></div>':'<div class="sms-closed-note">Переписка завершена</div>';
    return '<article class="sms-thread"><div class="sms-thread-head"><div><small>ПРОДАЖА · '+escapeStaffText(buyer.type||'КЛИЕНТ')+'</small><strong>'+escapeStaffText(buyer.buyerName||'Покупатель')+'</strong></div><span class="sms-status '+(active?'pending':'done')+'">'+(active?'НА СВЯЗИ':'ЗАВЕРШЕНО')+'</span></div><div class="sms-messages">'+bubbles+'</div><div class="sms-deal-meta"><span>Предложение: <b>'+money(buyer.offer||0)+'</b></span><span>Маржа сделки: <b>'+margin.toFixed(1)+'%</b></span></div>'+actions+'</article>';
  };
  let markup='';
  if(activeBuyer&&Array.isArray(activeBuyer.messages)&&activeBuyer.messages.length)markup+=buyerCard(activeBuyer,!!(state.customerReady&&!activeBuyer.closed));
  for(const old of archivedBuyerSms.slice(0,2))markup+=buyerCard(old,false);
  for(const thread of staffThreads){
    const messages=(Array.isArray(thread.messages)?thread.messages:[]).slice(-7);
    const bubbles=messages.map(message=>{
      const outgoing=message.from==='owner'||message.from==='you';
      const time=message.at?new Date(message.at).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'}):'';
      return '<div class="sms-bubble '+(outgoing?'outgoing':'incoming')+'">'+escapeStaffText(message.text||'')+'<time>'+time+'</time></div>';
    }).join('');
    const offer=thread.offer||{},pending=thread.status==='pending',isPurchase=thread.kind==='purchase';
    const margin=Number(thread.marginPct)||0,amount=Number(thread.amount)||0;
    const details=isPurchase
      ?'<div class="sms-deal-meta"><span>Покупка: <b>'+money(amount)+'</b></span><span>Ремонт: <b>'+money(offer.estimatedRepair||0)+'</b></span><span>Перепродажа: <b>'+money(offer.expectedSalePrice||0)+'</b></span><span>Маржа: <b>'+margin.toFixed(1)+'%</b></span></div>'
      :'<div class="sms-deal-meta"><span>Предложение: <b>'+money(amount)+'</b></span><span>Себестоимость: <b>'+money(offer.totalCost||0)+'</b></span><span>Макс. покупателя: <b>'+money(offer.buyerMaxPrice||amount)+'</b></span><span>Маржа: <b>'+margin.toFixed(1)+'%</b></span></div>';
    const actions=pending
      ?'<div class="sms-compose"><label>'+(isPurchase?'Твоя цена продавцу':'Твоя цена покупателю')+', ₽<input class="field" data-staff-counter-input="'+thread.id+'" type="number" min="1000" step="1000" value="'+(isPurchase?Math.max(1000,Math.round(amount*.97/1000)*1000):Math.round((amount+10000)/1000)*1000)+'"></label><div class="sms-actions"><button class="btn" data-staff-approve="'+thread.id+'">'+(isPurchase?'Разрешить покупку':'Принять продажу')+'</button><button class="btn orange" data-staff-counter="'+thread.id+'">Торговаться</button><button class="btn secondary" data-staff-reject="'+thread.id+'">Отказать</button></div></div>'
      :'<div class="sms-closed-note">'+(thread.status==='completed'?'Сделка закрыта':'Предложение отклонено')+'</div>';
    markup+='<article class="sms-thread"><div class="sms-thread-head"><div><small>'+(isPurchase?'ЗАКУПКИ':'ПРОДАЖИ')+' · '+escapeStaffText(thread.model||'Автомобиль')+'</small><strong>'+escapeStaffText(thread.contactName||'Отдел')+'</strong></div><span class="sms-status '+(pending?'pending':'done')+'">'+(pending?'ЖДЁТ ОТВЕТА':thread.status==='completed'?'ЗАВЕРШЕНО':'ЗАКРЫТО')+'</span></div><div class="sms-messages">'+bubbles+'</div>'+details+actions+'</article>';
  }
  root.innerHTML=markup||'<div class="sms-empty"><strong>Пока нет сообщений</strong><span>Переговоры с покупателями и согласование сделок сотрудников появятся здесь. Маржа ниже установленного порога '+(Number(state.staffTargetMarginPct)||30)+'% требует твоего решения.</span></div>';
  panel.classList.toggle('hidden',!smsPanelOpen);
  root.querySelectorAll('[data-staff-approve]').forEach(button=>button.onclick=()=>respondToStaffDeal(button.dataset.staffApprove,'approve'));
  root.querySelectorAll('[data-staff-reject]').forEach(button=>button.onclick=()=>respondToStaffDeal(button.dataset.staffReject,'reject'));
  root.querySelectorAll('[data-staff-counter]').forEach(button=>button.onclick=()=>{
    const input=root.querySelector('[data-staff-counter-input="'+button.dataset.staffCounter+'"]');
    respondToStaffDeal(button.dataset.staffCounter,'counter',Number(input?.value));
  });
  const accept=root.querySelector('[data-buyer-accept]');
  if(accept)accept.onclick=()=>{
    if(!activeBuyer||!state.customerReady)return;
    buyerSmsMessage('owner','Принимаю предложение за '+money(activeBuyer.offer)+'.');
    buyerSmsMessage('contact','Отлично, договорились. Спасибо за покупку!');
    completeSale(activeBuyer.offer,()=>{});
  };
  const counter=root.querySelector('[data-buyer-counter]');
  if(counter)counter.onclick=()=>negotiateWithBuyer(Number(root.querySelector('#sms-buyer-counter')?.value),()=>{});
  const refuse=root.querySelector('[data-buyer-refuse]');
  if(refuse)refuse.onclick=()=>{buyerSmsMessage('owner','Не готов принять предложение.');buyerLeaves('Ты отказался от покупателя.');};
}

function buyFirstCar(def,close){
  const purchaseDiscount=Math.min(.09,departmentEfficiency('procurement')*.015);
  const purchaseCost=Math.round(def.price*(1-purchaseDiscount));
  if(state.carOwned||state.cash<purchaseCost){showToast('Не хватает денег или сначала заверши текущую сделку');return;}
  if(def.vehicle)scene.remove(def.vehicle);
  const car=makeCar(def);
  scene.add(car);
  state.cash-=purchaseCost;
  state.dealCost=purchaseCost;
  state.carOwned=true;state.carSold=false;state.carListed=false;state.customerReady=false;
  state.ownedCarId=def.baseId||def.id;
  state.activeInventoryId=null;
  state.activeVehicleData=vehicleRecord(def);
  state.carPrice=def.resale;
  state.carCondition=def.condition;
  state.engineCondition=def.engine;
  state.bodyCondition=def.bodyCondition;
  car.visible=true;car.userData.speed=0;
  const ownLayout=dealershipLayouts.find(item=>item.slot===Number(accountProfile?.dealershipSlot))||dealershipLayouts[0];
  const parking=garageSlotWorld(0,ownLayout,state.companyLevel||1);
  const entry=dealershipEntryWorld(ownLayout,state.companyLevel||1);
  car.position.set(parking.x,.15,parking.z);
  player.position.set(entry.x,.1,entry.z);
  marketCar=car;state.currentVehicle=car;state.inVehicle=false;
  const offerIndex=marketOffers.findIndex(item=>item.id===def.id);
  if(offerIndex>=0)marketOffers.splice(offerIndex,1);
  const carIndex=cars.findIndex(item=>item.id===def.id);
  if(carIndex>=0)cars.splice(carIndex,1);
  scheduleMarketRestock();
  customer.visible=false;
  awardCompanyXp(15,true);
  awardStaffDepartmentXp('procurement',25);
  awardStaffDepartmentXp('logistics',10);
  close();save();updateHud();
  showToast(def.name+' куплен за '+money(purchaseCost)+(purchaseDiscount>0?' · скидка отдела закупок '+Math.round(purchaseDiscount*100)+'%':'')+'. Подойди к машине и нажми E, чтобы сесть.');
}
function openMarket(initialCategory='Эконом'){
  if(!marketOffers.length)restockMarket(12,false);
  const marketBody='<div class="market-category-tabs"><button type="button" class="btn" data-market-category="Эконом">Эконом</button><button type="button" class="btn secondary" data-market-category="Бизнес">Бизнес</button></div><div class="card-grid" id="market-cards"></div><div class="notice">Лоты обновляются автоматически: после покупки на площадку приезжает новый автомобиль. Смотри состояние двигателя и кузова перед сделкой.</div>';
  const m=modal('Авторынки','Выбери категорию площадки. После продажи или покупки запас авторынка пополняется новыми машинами.',marketBody);
  const cardRoot=m.panel.querySelector('#market-cards');
  let selected=initialCategory==='Бизнес'?'Бизнес':'Эконом';
  function render(){
    const available=!state.carOwned;
    const listed=marketOffers.filter(def=>def.category===selected);
    cardRoot.innerHTML=listed.map(def=>{
      const discount=Math.min(.09,departmentEfficiency('procurement')*.015);
      const purchasePrice=Math.round(def.price*(1-discount));
      const disabled=!available||state.cash<purchasePrice;
      const status=!available?'Сначала заверши текущую сделку':state.cash<purchasePrice?'Не хватает денег':'Доступен к покупке';
      const repair=Math.round((100-def.condition)*650);
      return '<div class="game-card"><div class="eyebrow">'+def.category+' · '+def.year+'</div><h3>'+def.name+'</h3><div class="muted">'+def.body+' · '+def.mileage+'</div><div class="stat-row"><span>Состояние</span><strong>'+def.condition+'%</strong></div><div class="stat-row"><span>Двигатель / кузов</span><strong>'+def.engine+'% / '+def.bodyCondition+'%</strong></div><div class="stat-row"><span>Средняя цена рынка</span><strong>'+money(def.marketValue)+'</strong></div><div class="stat-row"><span>Цена до скидки</span><strong>'+money(def.price)+'</strong></div>'+(discount>0?'<div class="stat-row"><span>Скидка отдела закупок</span><strong>−'+Math.round(discount*100)+'%</strong></div>':'')+'<div class="stat-row"><span>Ориентир ремонта</span><strong>'+money(repair)+'</strong></div><div class="price">'+money(purchasePrice)+'</div><div class="muted">'+status+'</div><button class="btn" data-buy-car="'+def.id+'" '+(disabled?'disabled':'')+'>Купить автомобиль</button></div>';
    }).join('')||'<div class="notice">В этой категории сейчас нет автомобилей. Новые лоты уже готовятся к поступлению.</div>';
    m.panel.querySelectorAll('[data-market-category]').forEach(button=>{
      button.classList.toggle('secondary',button.dataset.marketCategory!==selected);
    });
    m.panel.querySelectorAll('[data-buy-car]').forEach(button=>{
      button.onclick=()=>{
        const def=marketOffers.find(item=>item.id===button.dataset.buyCar);
        if(def)buyFirstCar(def,m.close);
      };
    });
  }
  m.panel.querySelectorAll('[data-market-category]').forEach(button=>{
    button.onclick=()=>{selected=button.dataset.marketCategory;render();};
  });
  render();
}
function openWorkshop(){
  if(!state.carOwned||state.carSold){modal('Автосервис','Пока нечего ремонтировать. Сначала купи автомобиль на авторынке.','<div class="notice">Механик осмотрит машину, проверит двигатель и кузов. Ремонт оплачивается отдельно.</div>');return;}
  const serviceEfficiency=departmentEfficiency('service');
  const baseRepair=state.activeVehicleData?.repairRequired
    ?Math.max(1000,Number(state.activeVehicleData.estimatedRepair)||1000)
    :10000;
  const serviceDiscount=Math.min(.25,serviceEfficiency*.02);
  const diagnosticCost=Math.max(1500,Math.round(2000*(1-serviceDiscount)/100)*100);
  const repairCost=Math.max(1000,Math.round(baseRepair*(1-serviceDiscount)/1000)*1000);
  const mandatory=state.activeVehicleData?.repairRequired===true;
  const canRepair=state.cash>=repairCost&&(state.carCondition<100||mandatory);
  const body='<div class="stat-row"><span>Общее состояние</span><strong>'+Math.round(state.carCondition)+'%</strong></div>'+
    '<div class="stat-row"><span>Двигатель</span><strong>'+Math.round(state.engineCondition)+'%</strong></div>'+
    '<div class="stat-row"><span>Кузов</span><strong>'+Math.round(state.bodyCondition)+'%</strong></div>'+
    (mandatory?'<div class="notice">Обязательное восстановление после свалки. До полного ремонта автомобиль нельзя выставить на продажу.</div>':'')+
    '<div class="stat-row"><span>Диагностика</span><strong>'+money(diagnosticCost)+'</strong></div>'+
    '<div class="stat-row"><span>'+(mandatory?'Полное восстановление аварийного автомобиля':'Комплексный ремонт')+'</span><strong>'+money(repairCost)+'</strong></div>'+
    '<div class="notice">Оценка включает двигатель и кузов. Скидка отдела сервиса: '+Math.round(serviceDiscount*100)+'%.</div>';
  const m=modal('Автосервис «Гараж №1»','Механик рассчитает вложения перед началом ремонта.',body,[
    {label:'Диагностика · '+money(diagnosticCost),kind:'secondary',disabled:state.cash<diagnosticCost,onClick:close=>{state.cash-=diagnosticCost;state.dealCost+=diagnosticCost;awardStaffDepartmentXp('service',12);save();updateHud();close();showToast('Диагностика завершена. Механик подтвердил стоимость восстановления.');}},
    {label:(mandatory?'Восстановить автомобиль · ':'Комплексный ремонт · ')+money(repairCost),disabled:!canRepair,onClick:close=>{
      state.cash-=repairCost;state.dealCost+=repairCost;state.engineCondition=98;state.bodyCondition=94;state.carCondition=96;state.carPrice+=20000;
      if(state.activeVehicleData){state.activeVehicleData.repairRequired=false;state.activeVehicleData.estimatedRepair=0;}
      awardStaffDepartmentXp('service',35);awardStaffDepartmentXp('finance',8);save();updateHud();close();
      showToast('Автомобиль восстановлен. Вложено в ремонт: '+money(repairCost)+'. Теперь его можно выставить на продажу.');
    }}
  ]);
}
function openLaptop(){
  if(state.activeVehicleData?.repairRequired){
    modal('Продажа недоступна','Сначала восстанови автомобиль, выигранный на свалке.','<div class="notice">Механик оценил обязательные вложения в '+money(state.activeVehicleData.estimatedRepair||0)+'. После ремонта объявление станет доступно.</div>');
    return;
  }
  if(!state.carOwned||state.carSold){modal('Рабочий стол','Твой ноутбук готов к работе. Сначала купи автомобиль, чтобы разместить объявление.','<div class="notice">Здесь будет твоя площадка объявлений. Покупатели будут видеть цену и состояние машины.</div>');return;}
  const def=state.activeVehicleData||carCatalogue.find(item=>item.id===state.ownedCarId)||carCatalogue[0];
  const carName=def.name+' · '+def.year;
  const minPrice=Math.round(def.price*.65);
  const maxPrice=Math.round(def.price*2.7);
  const listingFee=Math.max(250,500-Math.round(departmentEfficiency('finance')*50));
  const listed=state.carListed;
  const body=listed?
    '<div class="game-card"><div class="eyebrow">ОБЪЯВЛЕНИЕ АКТИВНО</div><h3>'+carName+'</h3><div class="muted">Твоё объявление опубликовано. Покупатель готов к осмотру.</div><div class="price">'+money(state.carPrice)+'</div><div class="stat-row"><span>Состояние</span><strong>'+state.carCondition+'%</strong></div></div>':
    '<div class="game-card"><div class="eyebrow">НОВОЕ ОБЪЯВЛЕНИЕ</div><h3>'+carName+'</h3><div class="muted">Проверь цену. Размещение стоит '+money(listingFee)+'. Машина должна быть у автосалона.</div><div style="margin-top:12px"><label class="muted" for="ask-price">Цена продажи, ₽</label><input id="ask-price" class="field" type="number" min="'+minPrice+'" max="'+maxPrice+'" value="'+Math.max(minPrice,state.carPrice)+'"></div><div class="stat-row"><span>Цена размещения</span><strong>'+money(listingFee)+'</strong></div><div class="stat-row"><span>Твоё состояние машины</span><strong>'+Math.round(state.carCondition)+'%</strong></div></div>';
  const m=modal('Ноутбук · AutoMarket','Здесь ты публикуешь объявления и управляешь продажами.',body);
  if(!listed){
    const button=document.createElement('button');button.className='btn';button.textContent='Опубликовать объявление · '+money(listingFee);m.panel.querySelector('.modal-actions').appendChild(button);
    button.onclick=()=>{
      const price=Number(m.panel.querySelector('#ask-price').value||0);
      if(state.cash<listingFee||price<minPrice||price>maxPrice){showToast('Проверь цену или баланс');return;}
      const ownLayout=dealershipLayouts.find(item=>item.slot===Number(accountProfile?.dealershipSlot))||dealershipLayouts[0];
      const shopPoint=dealershipDeskWorld(ownLayout,state.companyLevel||1);
      const parkingPoint=garageSlotWorld(0,ownLayout,state.companyLevel||1);
      if(dist2(player.position,shopPoint)>5.8||dist2(marketCar.position,parkingPoint)>7.5){showToast('Подойди к ноутбуку внутри салона и припаркуй машину на площадке перед входом');return;}
      state.cash-=listingFee;state.dealCost+=listingFee;state.carPrice=Math.round(price);
      awardStaffDepartmentXp('finance',10);state.carListed=true;state.listingFeePaid=true;state.tutorialStep=4;
      state.customerReady=false;save();updateHud();m.close();showToast('Объявление опубликовано! Покупатель скоро подъедет.');
      activeBuyer=null;scheduleNextBuyer(12000);
    };
  }
}
async function openJunkyard(){
  if(state.carOwned&&!state.carSold){
    modal('Приёмка автомобилей','Сначала заверши текущую сделку с машиной у своего автосалона.','<div class="notice">Нельзя принять второй автомобиль, пока текущий не продан. После продажи возвращайся к Борису — он покажет следующий привоз.</div>');
    return;
  }
  const m=modal('Свалка · приёмка Бориса','Аварийные автомобили привозят примерно раз в минуту. Начальная цена — около половины рыночной стоимости. Игроки соревнуются предложениями; побеждает самая высокая ставка.','<div class="notice" id="scrapyard-content">Связь с приёмщиком…</div>');
  const body=m.panel.querySelector('#scrapyard-content');
  const actions=m.panel.querySelector('.modal-actions');
  let refreshTimer=0,refreshBusy=false,awardedId='';
  async function refresh(){
    if(!m.panel.isConnected){clearInterval(refreshTimer);return;}
    if(refreshBusy)return;
    refreshBusy=true;
    const previousBidInput=body.querySelector('#scrapyard-bid');
    const previousBidValue=previousBidInput?.value||'';
    const previousBidFocused=previousBidInput&&document.activeElement===previousBidInput;
    const previousSelection=previousBidFocused?previousBidInput.selectionStart:null;
    try{
      const response=await apiRequest('/scrapyard/current');
      const lot=response.lot;
      renderScrapyardVehicle(lot);
      if(lot.status==='sold'&&lot.winnerId===accountProfile?.id&&response.save){
        const owned=Array.isArray(response.save.ownedCars)?response.save.ownedCars:[];
        const won=owned.find(item=>item.scrapyardLotId===lot.id);
        if(won&&awardedId!==lot.id){
          awardedId=lot.id;
          state.cash=Number.isFinite(Number(response.save.cash))?Number(response.save.cash):state.cash;
          state.ownedCars=owned;
          state.companyXp=Number.isFinite(Number(response.save.companyXp))?Number(response.save.companyXp):state.companyXp;
          state.scrapyardRevision=Math.max(0,Number(response.revision)||state.scrapyardRevision||0);
          refreshCompanyLevel(true);save();updateHud();
          showToast('Ты выиграл '+lot.name+'. Машина добавлена в автопарк — ремонт обязательный.');
        }
      }
      const seconds=lot.status==='open'?Math.max(0,Math.ceil((lot.endsAt-Date.now())/1000)):0;
      const garageCapacity=Math.max(1,Math.min(100,Number(state.companyLevel)||1));
      const garageFull=(state.ownedCars||[]).length>=garageCapacity;
      const bidRows=(lot.bids||[]).map((bid,index)=>
        '<div class="stat-row"><span>'+(index===0?'Лидер · ':'')+escapeStaffText(bid.companyName)+'</span><strong>'+money(bid.amount)+'</strong></div>'
      ).join('');
      const conditionLabel=lot.condition<=15?'Критическое · под восстановление':lot.condition<=22?'Тяжёлые повреждения':'Серьёзные повреждения';
      let statusBlock='';
      if(lot.status==='open'){
        statusBlock='<div class="notice">Приёмщик Борис ждёт предложения. До закрытия торгов: <strong>'+seconds+' сек.</strong>'+(lot.leaderId===accountProfile?.id?' Ты сейчас лидируешь.':'')+'</div>';
      }else if(lot.status==='sold'){
        statusBlock='<div class="notice">'+(lot.winnerId===accountProfile?.id?'Ты забрал автомобиль! Он уже находится в твоём автопарке.':'Автомобиль передан компании «'+escapeStaffText(lot.winnerName||'Победитель')+'».')+' Следующий привоз будет скоро.</div>';
      }else{
        statusBlock='<div class="notice">Покупателей не нашлось. Машину отправили на повторную обработку. Следующий привоз скоро.</div>';
      }
      body.innerHTML='<div class="game-card"><div class="eyebrow">НОВЫЙ ПРИВОЗ · '+escapeStaffText(lot.category)+'</div><h3>'+escapeStaffText(lot.name)+'</h3><div class="muted">'+conditionLabel+' · обязательный ремонт</div>'+
        '<div class="stat-row"><span>Рыночная стоимость исправной машины</span><strong>'+money(lot.marketPrice)+'</strong></div>'+
        '<div class="stat-row"><span>Начальная цена (50%)</span><strong>'+money(lot.openingPrice)+'</strong></div>'+
        '<div class="stat-row"><span>Текущая максимальная ставка</span><strong>'+money(lot.currentBid||lot.openingPrice)+'</strong></div>'+
        '<div class="stat-row"><span>Твоё предложение</span><strong>'+(lot.ownBid?money(lot.ownBid):'Пока нет')+'</strong></div>'+
        '<div class="stat-row"><span>Общее состояние</span><strong>'+lot.condition+'%</strong></div>'+
        '<div class="stat-row"><span>Двигатель</span><strong>'+lot.engineCondition+'%</strong></div>'+
        '<div class="stat-row"><span>Кузов</span><strong>'+lot.bodyCondition+'%</strong></div>'+
        '<div class="stat-row"><span>Обязательные вложения в ремонт</span><strong style="color:#edb777">'+money(lot.repairCost)+'</strong></div>'+
        '<div class="stat-row"><span>Всего вложений при стартовой цене</span><strong>'+money(lot.openingPrice+lot.repairCost)+'</strong></div>'+
        '<div class="stat-row"><span>Участников торгов</span><strong>'+lot.bidsCount+'</strong></div>'+
        '<div class="stat-row"><span>Лидер торгов</span><strong>'+escapeStaffText(lot.leaderName||'Пока нет ставок')+'</strong></div>'+
        '</div>'+statusBlock+(bidRows?'<div class="game-card"><div class="eyebrow">ПРЕДЛОЖЕНИЯ ИГРОКОВ</div>'+bidRows+'</div>':'<div class="muted">Пока никто не сделал предложение. Если ты один — достаточно твоей ставки, и после завершения торгов машина достанется тебе.</div>');
      actions.innerHTML='';
      if(lot.status==='open'){
        const input=document.createElement('input');
        input.className='field';input.type='number';input.id='scrapyard-bid';input.min=lot.minNextBid;input.step=1000;input.value=previousBidValue?Math.max(lot.minNextBid,Number(previousBidValue)||lot.minNextBid):(lot.ownBid?Math.max(lot.minNextBid,lot.ownBid+1000):lot.minNextBid);
        input.setAttribute('aria-label','Твоё предложение за аварийный автомобиль в рублях');
        actions.appendChild(input);
        if(previousBidFocused){input.focus();try{input.setSelectionRange(previousSelection,previousSelection);}catch{}}
        const button=document.createElement('button');
        button.className='btn';button.textContent=garageFull?'Гараж заполнен · '+garageCapacity+' мест':'Предложить цену · от '+money(lot.minNextBid);
        button.disabled=garageFull;
        button.onclick=async()=>{
          const amount=Number(input.value);
          button.disabled=true;
          try{
            const placed=await apiRequest('/scrapyard/bid',{method:'POST',body:JSON.stringify({lotId:lot.id,amount})});
            showToast(placed.message||'Предложение принято.');
            await refresh();
          }catch(error){showToast(error.message);await refresh();}
          finally{button.disabled=false;}
        };
        actions.appendChild(button);
      }else{
        const info=document.createElement('div');info.className='notice';info.textContent='Следующий аварийный автомобиль приедет скоро.';actions.appendChild(info);
      }
    }catch(error){
      body.innerHTML='<div class="notice">'+escapeStaffText(error.message)+'</div>';
    }finally{refreshBusy=false;}
  }
  await refresh();
  refreshTimer=setInterval(refresh,2000);
}
async function openAuction(){
  const m=modal('Автомобильный аукцион','Здесь торгуются четыре компании и независимые боты. У каждого лота своя рыночная цена, состояние и предполагаемые вложения.','<div class="notice">Загружаем текущие торги…</div>');
  const body=m.panel.querySelector('.modal-body');
  const actions=m.panel.querySelector('.modal-actions');
  let refreshTimer=null;
  async function refresh(){
    if(!m.panel.isConnected){if(refreshTimer)clearInterval(refreshTimer);return;}
    try{
      const result=await apiRequest('/auction/current');
      const lot=result.auction;
      if(!lot){body.innerHTML='<div class="notice">Сейчас нет активного лота.</div>';return;}
      const margin=lot.marketPrice-lot.currentBid-lot.fees-lot.repairCost;
      const seconds=Math.max(0,Math.ceil((lot.endsAt-Date.now())/1000));
      const leading=lot.leader===accountProfile?.id;
      const garageCapacity=Math.max(1,Math.min(100,Number(state.companyLevel)||1));
      const garageFull=(state.ownedCars||[]).length>=garageCapacity;
      body.innerHTML='<div class="game-card"><div class="eyebrow">'+lot.category+' · ТОРГИ</div><h3>'+lot.name+'</h3><div class="stat-row"><span>Общее состояние</span><strong>'+lot.condition+'%</strong></div><div class="stat-row"><span>Двигатель / кузов</span><strong>'+lot.engineCondition+'% / '+lot.bodyCondition+'%</strong></div><div class="stat-row"><span>Средняя рыночная цена</span><strong>'+money(lot.marketPrice)+'</strong></div><div class="stat-row"><span>Текущая ставка</span><strong>'+money(lot.currentBid)+'</strong></div><div class="stat-row"><span>Аукционные сборы</span><strong>'+money(lot.fees)+'</strong></div><div class="stat-row"><span>Оценка ремонта</span><strong>'+money(lot.repairCost)+'</strong></div><div class="stat-row"><span>Маржа по текущей цене</span><strong style="color:'+(margin>0?'#c8ed78':'#ed7772')+'">'+money(margin)+'</strong></div><div class="stat-row"><span>Лидер торгов</span><strong>'+lot.leaderName+'</strong></div><div class="stat-row"><span>До завершения</span><strong>'+seconds+' сек.</strong></div>'+(leading?(garageFull?'<div class="notice">Ты лидируешь, но гараж заполнен ('+(state.ownedCars||[]).length+'/'+garageCapacity+'). Освободи место или повысь уровень автосалона.</div>':'<div class="notice">Ты лидируешь. В гараже '+((state.ownedCars||[]).length)+'/'+garageCapacity+' мест занято.</div>'):'<div class="notice">Боты считают ремонт, сборы и потенциальную прибыль. Они не будут перебивать ставки выше своего лимита. Гараж: '+(state.ownedCars||[]).length+'/'+garageCapacity+'.</div>')+'</div>';
      actions.innerHTML='';
      if(lot.status==='open'&&seconds===0&&leading){
        const claim=document.createElement('button');claim.className='btn';claim.textContent=garageFull?'Гараж заполнен · '+garageCapacity+' мест':'Забрать автомобиль · '+money(lot.currentBid+lot.fees);
        claim.disabled=garageFull;
        claim.onclick=async()=>{
          claim.disabled=true;
          try{
            const claimed=await apiRequest('/auction/claim',{method:'POST',body:JSON.stringify({auctionId:lot.id})});
            state.cash=claimed.save.cash;
            state.dealCost=claimed.save.dealCost;
            state.ownedCars=Array.isArray(claimed.save.ownedCars)?claimed.save.ownedCars:[];
            state.companyXp=(Number(claimed.save.companyXp)||0)+70;
            refreshCompanyLevel(true);
            awardStaffDepartmentXp('procurement',25);
            awardStaffDepartmentXp('logistics',10);
            save();updateHud();
            showToast('Автомобиль добавлен в автопарк. Здесь можно поставить его на площадку салона.');
            m.close();
            openGarage();
          }catch(error){showToast(error.message);}
          finally{claim.disabled=false;}
        };
        actions.appendChild(claim);
      }else if(lot.status==='open'){
        const bid=document.createElement('input');bid.className='field';bid.type='number';bid.id='auction-bid';bid.min=lot.minNextBid;bid.value=lot.minNextBid;bid.setAttribute('aria-label','Твоя ставка в рублях');
        actions.appendChild(bid);
        const button=document.createElement('button');button.className='btn';button.textContent='Сделать ставку';
        button.onclick=async()=>{
          const amount=Number(bid.value);
          button.disabled=true;
          try{
            const response=await apiRequest('/auction/bid',{method:'POST',body:JSON.stringify({auctionId:lot.id,amount})});
            showToast(response.message||'Ставка принята.');
            await refresh();
          }catch(error){showToast(error.message);await refresh();}
          finally{button.disabled=false;}
        };
        actions.appendChild(button);
      }else{
        const info=document.createElement('div');info.className='notice';info.textContent='Этот лот завершён. Скоро появится следующий автомобиль.';actions.appendChild(info);
      }
    }catch(error){
      body.innerHTML='<div class="notice">'+error.message+'</div>';
    }
  }
  await refresh();
  refreshTimer=setInterval(refresh,3500);
}
function activateOwnedCar(carId,close){
  if(state.carOwned&&!state.carSold){showToast('Сначала заверши сделку с текущим автомобилем.');return;}
  const owned=state.ownedCars.find(item=>item.id===carId);
  if(!owned){showToast('Автомобиль не найден в автопарке.');return;}
  if(owned.staffManaged){owned.staffManaged=false;owned.businessStatus='player-managed';refreshStaffFleetDisplay();}
  const record=auctionCarRecord(owned);
  state.activeInventoryId=owned.id;
  state.activeVehicleData=record;
  state.ownedCarId=record.baseId;
  state.carOwned=true;state.carSold=false;state.carListed=false;state.customerReady=false;state.customerMood=0;
  state.dealCost=record.price;
  state.carPrice=Math.max(record.resale,record.price+5000);
  state.carCondition=record.condition;
  state.engineCondition=record.engine;
  state.bodyCondition=record.bodyCondition;
  const layout=dealershipLayouts.find(item=>item.slot===Number(accountProfile?.dealershipSlot))||dealershipLayouts[0];
  const entry=dealershipEntryWorld(layout,state.companyLevel||1);
  player.position.set(entry.x,.1,entry.z);
  state.inVehicle=false;
  const vehicle=spawnActiveVehicle(record,layout);
  vehicle.userData.name=record.name;vehicle.userData.type=record.body;
  customer.visible=false;
  save();updateHud();
  if(close)close();
  showToast(record.name+' доставлен на площадку твоего автосалона.');
}
function serviceCountdownText(milliseconds){
  const seconds=Math.max(0,Math.ceil(milliseconds/1000));
  return String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0');
}
function refreshGarageServiceTimers(){
  modalRoot.querySelectorAll('[data-service-timer]').forEach(node=>{
    const car=(state.ownedCars||[]).find(item=>item.id===node.dataset.serviceTimer);
    if(!car||car.businessStatus!=='in-service'||!Number(car.serviceCompleteAt)){
      node.hidden=true;
      return;
    }
    node.hidden=false;
    const caption=node.querySelector('span');
    const value=node.querySelector('strong');
    if(car.serviceWaitingForBudget){
      if(caption)caption.textContent='ОЖИДАЕТ БЮДЖЕТ НА РЕМОНТ';
      if(value)value.textContent='Проверка через '+serviceCountdownText(Number(car.serviceCompleteAt)-Date.now());
      return;
    }
    if(caption)caption.textContent='РЕМОНТ НА ПОДЪЁМНИКЕ';
    const remaining=Number(car.serviceCompleteAt)-Date.now();
    if(value)value.textContent=remaining>0?serviceCountdownText(remaining):'Завершение…';
  });
}
function openGarage(){
  const items=Array.isArray(state.ownedCars)?state.ownedCars:[];
  const capacity=Math.max(1,Math.min(100,Number(state.companyLevel)||1));
  const activeAlreadyStored=!!state.activeInventoryId&&items.some(item=>item.id===state.activeInventoryId);
  const used=items.length+(state.carOwned&&!state.carSold&&!activeAlreadyStored?1:0);
  const free=Math.max(0,capacity-used);
  const body='<div class="personnel-summary"><div><small>ГАРАЖНЫЕ МЕСТА</small><strong>'+items.length+' / '+capacity+'</strong></div><div><small>СВОБОДНО</small><strong>'+free+'</strong></div><div><small>УРОВЕНЬ САЛОНА</small><strong>'+capacity+' / 100</strong></div></div><div class="card-grid" id="garage-cards">'+items.map(car=>{
    const active=state.activeInventoryId===car.id;
    const condition=Math.round(Number(car.condition)||0);
    const sourceLabel=car.staffManaged?'АВТОБИЗНЕС · КУПЛЕНО КОМАНДОЙ':car.source==='scrapyard'?'СВАЛКА · АВАРИЙНЫЙ АВТОМОБИЛЬ':'АУКЦИОН · '+(car.category||'АВТОМОБИЛЬ');
    const staffState=car.businessStatus==='in-transit'?'Машина едет к своему парковочному месту':car.businessStatus==='needs-repair'?'Механики готовят восстановление':car.businessStatus==='to-service'?'Едет в автосервис':car.businessStatus==='service-queue'?'Ожидает свободный подъёмник':car.businessStatus==='moving-to-lift'?'Заезжает на подъёмник':car.businessStatus==='in-service'?'На подъёмнике · идёт ремонт':car.businessStatus==='returning-to-showroom'?'Возвращается на парковку':car.businessStatus==='ready-for-sale'?'Готова к продаже отделом':'';
    const serviceTimer=car.staffManaged?'<div class="garage-service-timer" data-service-timer="'+escapeStaffText(car.id)+'" hidden><span>РЕМОНТ НА ПОДЪЁМНИКЕ</span><strong>00:30</strong></div>':'';
    return '<div class="game-card"><div class="eyebrow">'+sourceLabel+'</div><h3>'+String(car.model||'Автомобиль')+'</h3><div class="muted">Состояние '+condition+'% · двигатель '+Math.round(car.engineCondition||0)+'% · кузов '+Math.round(car.bodyCondition||0)+'%</div><div class="stat-row"><span>Покупка</span><strong>'+money((Number(car.purchasePrice)||0)+(Number(car.fees)||0))+'</strong></div><div class="stat-row"><span>Рыночная цена</span><strong>'+money(car.marketPrice||0)+'</strong></div><div class="stat-row"><span>Оценка ремонта</span><strong>'+money(car.estimatedRepair||0)+'</strong></div>'+(car.repairRequired?'<div class="notice">Ремонт обязателен. Продажа пока заблокирована.</div>':'')+(staffState?'<div class="garage-staff-status">'+staffState+'</div>':'')+serviceTimer+'<div class="muted">'+(active?'Сейчас находится у твоего автосалона':'Хранится в автопарке')+'</div><button class="btn" data-activate-car="'+String(car.id)+'" '+(active||state.carOwned?'disabled':'')+'>'+(active?'Уже на площадке':'Поставить в работу')+'</button></div>';
  }).join('')+Array.from({length:free},(_,i)=>'<div class="game-card garage-empty-slot"><div class="eyebrow">ГАРАЖНОЕ МЕСТО '+(items.length+i+1)+'</div><h3>Свободный слот</h3><div class="muted">Можно занять следующим автомобилем с аукциона.</div></div>').join('')+'</div>';
  const m=modal('Мой автопарк','На каждом уровне компании открывается одно дополнительное гаражное место. Сейчас доступно '+capacity+' мест.',body);
  m.panel.querySelectorAll('[data-activate-car]').forEach(button=>{
    button.onclick=()=>activateOwnedCar(button.dataset.activateCar,m.close);
  });
  refreshGarageServiceTimers();
  const serviceTimerInterval=setInterval(()=>{
    if(!m.panel.isConnected){clearInterval(serviceTimerInterval);return;}
    refreshGarageServiceTimers();
  },250);
}
const customer=createHumanoidRig(4);scene.add(customer);customer.visible=!!state.customerReady;
customer.position.set(dealershipLayouts[0].x+7,.1,dealershipLayouts[0].spawnZ);
const scrapyardKeeper=createHumanoidRig(5,'Борис · приёмщик',true);scene.add(scrapyardKeeper);
scrapyardKeeper.position.set(8,.1,115.2);scrapyardKeeper.rotation.y=-Math.PI*.25;

const pedestrians=[];
for(let i=0;i<6;i++){
  const side=i%2===0?-1:1;
  const startX=-140+((i*53)%280);
  const walker=createHumanoidRig((i+1)%humanPalettes.length);
  walker.position.set(startX,.1,side*9.15);
  const direction=i%3===0?-1:1;
  walker.rotation.y=direction>0?-Math.PI/2:Math.PI/2;
  scene.add(walker);
  pedestrians.push({mesh:walker,direction,speed:1.0+(i%4)*.24,min:-155,max:155});
}
function updatePedestrianTraffic(dt){
  for(const person of pedestrians){
    person.mesh.position.x+=person.direction*person.speed*dt;
    if(person.mesh.position.x>person.max){person.mesh.position.x=person.max;person.direction=-1;}
    if(person.mesh.position.x<person.min){person.mesh.position.x=person.min;person.direction=1;}
    person.mesh.rotation.y=person.direction>0?-Math.PI/2:Math.PI/2;
    const dx=person.mesh.position.x-camera.position.x,dz=person.mesh.position.z-camera.position.z;
    person.mesh.visible=(dx*dx+dz*dz)<95*95;
    if(person.mesh.visible)animateHumanoid(person.mesh,dt,true);
  }
  animateHumanoid(customer,dt,false);
  animateHumanoid(scrapyardKeeper,dt,false);
  const keeperDistance=(scrapyardKeeper.position.x-camera.position.x)**2+(scrapyardKeeper.position.z-camera.position.z)**2;
  scrapyardKeeper.visible=keeperDistance<120*120;
}
function makeBuyerProfile(){
  const profiles=[
    {type:'Семейный покупатель',name:['Алексей','Дмитрий','Игорь','Сергей'],start:.79,ceiling:.955,patience:3,reason:'Ищет надёжную машину на каждый день. Внимательно проверяет кузов и обслуживание.'},
    {type:'Перекупщик',name:['Роман','Максим','Антон','Влад'],start:.73,ceiling:.91,patience:2,reason:'Считает маржу и расходы на перепродажу. Сильно сбивает цену и не любит ждать.'},
    {type:'Любитель марки',name:['Евгений','Павел','Артём','Никита'],start:.85,ceiling:1.015,patience:2,reason:'Модель ему нравится, но он всё равно проверяет состояние и пытается сторговать скидку.'},
    {type:'Практичный водитель',name:['Михаил','Андрей','Олег','Виктор'],start:.81,ceiling:.965,patience:2,reason:'Сравнивает цену с рынком, обращает внимание на двигатель и предстоящий ремонт.'},
    {type:'Срочный покупатель',name:['Кирилл','Рустам','Денис','Глеб'],start:.88,ceiling:.99,patience:1,reason:'Машина нужна быстро. Готов платить больше среднего, но бюджет у него ограничен.'}
  ];
  const profile=profiles[Math.floor(Math.random()*profiles.length)];
  const quality=clamp((state.carCondition*.42+state.engineCondition*.36+state.bodyCondition*.22)/100,0,1);
  const salesBonus=Math.min(.045,departmentEfficiency('sales')*.0075);
  const ceilingFactor=clamp(profile.ceiling+(quality-.65)*.09+(Math.random()-.5)*.045+salesBonus,.76,1.12);
  const openingFactor=clamp(profile.start+(quality-.65)*.055+(Math.random()-.5)*.055+salesBonus*.45,.68,ceilingFactor-.025);
  const maxPrice=Math.max(1000,Math.floor(state.carPrice*ceilingFactor/1000)*1000);
  const offer=Math.max(1000,Math.min(maxPrice-1000,Math.floor(state.carPrice*openingFactor/1000)*1000));
  let concern='Сначала хочу проверить документы и прокатиться.';
  if(state.engineCondition<60)concern='Двигатель работает неидеально. Придётся закладывать деньги на ремонт.';
  else if(state.bodyCondition<60)concern='По кузову есть вопросы: придётся вкладываться в косметику.';
  else if(state.carCondition>=90&&state.engineCondition>=90)concern='Состояние хорошее, но цена всё равно кажется высокой.';
  else if(state.carCondition<75)concern='Есть следы износа. За такую цену хотелось бы получить скидку.';
  return {
    ...profile,
    buyerName:profile.name[Math.floor(Math.random()*profile.name.length)],
    maxPrice,
    offer,
    patience:profile.patience,
    round:0,
    concern,
    quality
  };
}
function scheduleNextBuyer(delay=14000){
  clearTimeout(buyerArrivalTimer);
  buyerArrivalTimer=setTimeout(()=>{
    if(state.carListed&&!state.carSold){
      activeBuyer=makeBuyerProfile();
      state.customerReady=true;customer.visible=true;
      // The buyer starts the conversation by SMS; the owner does not have to walk up to the NPC.
      openCustomer();
      save();updateHud();
      showToast(activeBuyer.buyerName+' написал тебе SMS по объявлению.');
    }
  },delay);
}
function buyerLeaves(message){
  if(activeBuyer){buyerSmsMessage('contact',message);activeBuyer.closed=true;archiveBuyerSms();}
  activeBuyer=null;
  state.customerReady=false;state.customerMood=0;
  customer.visible=false;
  save();updateHud();renderSmsPanel();
  showToast(message+' Объявление осталось активно, скоро приедет другой покупатель.');
  scheduleNextBuyer(16000+Math.floor(Math.random()*8000));
}
function openCustomer(){
  if(!state.customerReady||!state.carListed)return;
  if(!activeBuyer)activeBuyer=makeBuyerProfile();
  const buyer=activeBuyer;
  const carName=state.currentVehicle?.userData?.name||state.activeVehicleData?.name||'Автомобиль';
  if(!Array.isArray(buyer.messages)||!buyer.messages.length){
    buyer.messages=[
      {from:'contact',text:'Здравствуйте! Интересует ваш '+carName+'. '+(buyer.reason||'Хотел бы обсудить покупку.'),at:Date.now()},
      {from:'contact',text:(buyer.concern||'Есть несколько вопросов по состоянию автомобиля.')+' Могу предложить '+money(buyer.offer)+'.',at:Date.now()+1}
    ];
  }
  openSmsPanel(true);
}
function negotiateWithBuyer(askingPrice,close){
  const buyer=activeBuyer;
  if(!buyer||!state.customerReady||!state.carListed)return;
  const ask=Math.round(Number(askingPrice)/1000)*1000;
  if(!Number.isFinite(ask)||ask<=buyer.offer||ask>Math.round(state.carPrice*1.3)){
    showToast('Встречная цена должна быть выше предложения покупателя и не превышать 130% цены объявления.');return;
  }
  buyer.round++;buyerSmsMessage('owner','Могу продать за '+money(ask)+'.');
  const gapRatio=(buyer.maxPrice-ask)/Math.max(1,buyer.maxPrice);
  const acceptanceChance=clamp(.42+gapRatio*1.8+buyer.patience*.055-buyer.round*.055,.08,.94);
  if(ask<=buyer.maxPrice&&Math.random()<acceptanceChance){
    buyerSmsMessage('contact','Согласен на '+money(ask)+'. Договорились!');
    completeSale(ask,()=>{});showToast(buyer.buyerName+' согласился на '+money(ask)+'. Сделка закрыта.');return;
  }
  buyer.patience--;
  if(buyer.patience<=0){buyerSmsMessage('contact','Извините, не получилось договориться. Я уезжаю.');buyerLeaves(buyer.buyerName+' не принял твою цену и уехал.');return;}
  const increment=Math.max(1000,Math.round((buyer.maxPrice-buyer.offer)*(ask>buyer.maxPrice?.56:.38)/1000)*1000);
  buyer.offer=Math.min(buyer.maxPrice,buyer.offer+increment);
  buyerSmsMessage('contact','Это выше моего бюджета. Могу подняться до '+money(buyer.offer)+'. Что скажешь?');
  renderSmsPanel(true);if(typeof close==='function')close();
}
function openCustomerCounter(){
  const buyer=activeBuyer;
  if(!buyer||!state.customerReady||!state.carListed)return;
  buyerSmsMessage('contact','Я пересмотрел бюджет. Теперь могу предложить '+money(buyer.offer)+'. Готовы договориться?');
  openSmsPanel(true);
}
function completeSale(amount,close){
  if(activeBuyer){buyerSmsMessage('contact','Сделка подтверждена. Спасибо!');archiveBuyerSms();}
  const dealProfit=amount-state.dealCost;
  if(state.activeInventoryId)state.ownedCars=(state.ownedCars||[]).filter(item=>item.id!==state.activeInventoryId);
  state.activeInventoryId=null;state.activeVehicleData=null;
  activeBuyer=null;clearTimeout(buyerArrivalTimer);
  state.cash+=amount;state.totalProfit+=dealProfit;state.sales++;state.reputation+=2;
  awardStaffDepartmentXp('sales',40);awardStaffDepartmentXp('finance',18);awardStaffDepartmentXp('logistics',8);
  state.carSold=true;state.carOwned=false;state.carListed=false;state.customerReady=false;state.ownedCarId=null;
  awardCompanyXp(180+Math.max(0,Math.round(dealProfit/1800)),true);
  const soldCar=state.currentVehicle||marketCar;
  if(soldCar)soldCar.visible=false;
  state.currentVehicle=null;state.inVehicle=false;
  customer.visible=false;if(typeof close==='function')close();save();updateHud();renderSmsPanel();renderActivityFeed();showToast('Сделка закрыта! На счет поступило '+money(amount)+'.');
}
function interact(type,markerData=null){
  if(type==='market')openMarket(markerData?.marketCategory||'Эконом');
  if(type==='auction')openAuction();
  if(type==='workshop')openWorkshop();
  if(type==='laptop')openLaptop();
  if(type==='junkyard')openJunkyard();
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
    if((m.type==='customer'||m.type==='laptop')&&m.slot!==Number(accountProfile?.dealershipSlot))continue;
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
  if(!state.inVehicle){
    for(const [id,vehicle] of staffFleetVisuals){
      const d=Math.hypot(p.x-vehicle.position.x,p.z-vehicle.position.z);
      if(d<3.7&&d<bestD){
        const car=(state.ownedCars||[]).find(item=>item.id===id);
        if(car){best={type:'staff-car',label:'E · Осмотреть '+(car.model||'автомобиль'),carId:id};bestD=d;}
      }
    }
  }
  return best;
}
function onInteract(){
  if(modalRoot.childElementCount)return;
  const n=nearby;
  if(!n){showToast('Рядом пока нечего делать');return;}
  if(state.inVehicle){if(n.type==='workshop'){interact('workshop');}else showToast('Сначала выйди из автомобиля клавишей F');return;}
  if(n.type==='car'){enterVehicle(marketCar);return;}
  if(n.type==='staff-car'){openStaffCarInfo(n.carId);return;}
  interact(n.type,n);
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
document.getElementById('garage-button').onclick=()=>openGarage();
document.getElementById('personnel-button').onclick=()=>openPersonnel();
document.getElementById('sms-launcher').onclick=()=>{smsPanelOpen=!smsPanelOpen;renderSmsPanel();};
document.getElementById('sms-close').onclick=()=>{smsPanelOpen=false;renderSmsPanel();};
document.getElementById('sound-toggle').onclick=()=>{state.muted=!state.muted;document.getElementById('sound-toggle').textContent=state.muted?'×':'♫';showToast(state.muted?'Звук выключен':'Звук включён');};

function dealershipWallColliders(layout){
  const building=dealershipBuildings.find(item=>item.userData.layout.slot===layout.slot);
  const level=building?.userData.level||1;
  const scale=dealershipGrowth(level);
  const dir=layout.side==='north'?1:-1;
  const frontZ=layout.z+dir*6.45*scale.z;
  const backZ=layout.z-dir*6.45*scale.z;
  const halfWidth=9.45*scale.x,gapHalf=2.25*scale.x;
  const segmentWidth=halfWidth-gapHalf;
  const segmentCenter=(halfWidth+gapHalf)/2;
  return [
    {x:layout.x-halfWidth,z:layout.z,w:.9*scale.x,d:13*scale.z},
    {x:layout.x+halfWidth,z:layout.z,w:.9*scale.x,d:13*scale.z},
    {x:layout.x,z:backZ,w:19*scale.x,d:.9*scale.z},
    {x:layout.x-segmentCenter,z:frontZ,w:segmentWidth,d:.9*scale.z},
    {x:layout.x+segmentCenter,z:frontZ,w:segmentWidth,d:.9*scale.z}
  ];
}
let obstacles=[];
function refreshDealershipObstacles(){
  obstacles=[
    ...dealershipLayouts.flatMap(dealershipWallColliders),
    ...serviceSites.map(site=>({x:site.x,z:site.z,w:17,d:9})),{x:153,z:78,w:18,d:13},
    ...marketHalls.map(h=>({x:h.x,z:h.z,w:23,d:12})),
    {x:0,z:130,w:30,d:25}
  ];
}
refreshDealershipObstacles();
function movePlayer(dt){
  const forward=(keys.KeyW||keys.ArrowUp?1:0)-(keys.KeyS||keys.ArrowDown?1:0);
  const side=(keys.KeyD?1:0)-(keys.KeyA?1:0);
  const len=Math.hypot(forward,side)||1;
  if(!forward&&!side){
    animateHumanoid(player,dt,false);
    return;
  }
  const speed=keys.ShiftLeft||keys.ShiftRight?9.5:5.8;
  const angle=yaw;
  const dx=(-Math.sin(angle)*forward+Math.cos(angle)*side)/len;
  const dz=(-Math.cos(angle)*forward-Math.sin(angle)*side)/len;
  const nx=player.position.x+dx*speed*dt,nz=player.position.z+dz*speed*dt;
  if(Math.abs(nx)<310&&Math.abs(nz)<270){
    let blocked=false;
    for(const o of obstacles){if(nx>o.x-o.w/2-1.0&&nx<o.x+o.w/2+1.0&&nz>o.z-o.d/2-1.0&&nz<o.z+o.d/2+1.0)blocked=true;}
    if(!blocked){player.position.x=nx;player.position.z=nz;}
  }
  player.rotation.y=Math.atan2(-dx,-dz);
  animateHumanoid(player,dt,true,!!(keys.ShiftLeft||keys.ShiftRight));
}
function moveCar(dt){
  const car=state.currentVehicle;if(!car)return;
  let speed=car.userData.speed||0;
  if(keys.KeyW||keys.ArrowUp)speed+=20*dt;
  if(keys.KeyS||keys.ArrowDown)speed-=27*dt;
  if(!keys.KeyW&&!keys.KeyS&&!keys.ArrowUp&&!keys.ArrowDown)speed*=Math.pow(.985,dt*60);
  speed=clamp(speed,-9,24);
  let steering=(keys.KeyA||keys.ArrowLeft?1:0)-(keys.KeyD||keys.ArrowRight?1:0);
  let heading=vehicleWorldYaw(car);
  if(Math.abs(speed)>.4)heading+=steering*dt*(1.9*Math.min(1,Math.abs(speed)/7))*(speed>=0?1:-1);
  setVehicleWorldYaw(car,heading);
  const vx=-Math.sin(heading)*speed*dt,vz=-Math.cos(heading)*speed*dt;
  const nx=car.position.x+vx,nz=car.position.z+vz;
  let blocked=Math.abs(nx)>310||Math.abs(nz)>270;
  for(const o of obstacles){if(nx>o.x-o.w/2-1.2&&nx<o.x+o.w/2+1.2&&nz>o.z-o.d/2-1.2&&nz<o.z+o.d/2+1.2)blocked=true;}
  if(anyVehicleBlocks(vehicleObb(car,nx,nz,heading),null,car))blocked=true;
  if(blocked){speed*=-.22;state.carCondition=Math.max(15,state.carCondition-.12);}
  else{car.position.x=nx;car.position.z=nz;}
  car.userData.speed=speed;
  const wheelAngularSpeed=speed/(car.userData.wheelRadius||.36);
  car.userData.wheels.forEach(({pivot,axis})=>{pivot.rotation[axis]+=wheelAngularSpeed*dt;});
  const ownLayout=dealershipLayouts.find(item=>item.slot===Number(accountProfile?.dealershipSlot))||dealershipLayouts[0];
  const ownBay=garageSlotWorld(0,ownLayout,state.companyLevel||1);
  if(state.carOwned&&Math.hypot(car.position.x-ownBay.x,car.position.z-ownBay.z)<28){state.tutorialStep=Math.max(state.tutorialStep,3);}
}
function updateCamera(dt){
  const p=playerPosition();const distance=state.inVehicle?10.8:5.8;
  const target=new THREE.Vector3(p.x,p.y+(state.inVehicle?1.6:1.45),p.z);
  const offset=new THREE.Vector3(Math.sin(yaw)*distance*Math.cos(pitch),distance*(.22+pitch),Math.cos(yaw)*distance*Math.cos(pitch));
  const desired=target.clone().add(offset);
  camera.position.lerp(desired,1-Math.pow(.001,dt));camera.lookAt(target);
}


function remoteNameTexture(name){
  const canvas=document.createElement('canvas');canvas.width=512;canvas.height=112;
  const ctx=canvas.getContext('2d');ctx.fillStyle='rgba(12,21,24,.86)';
  ctx.beginPath();ctx.roundRect(6,6,500,100,24);ctx.fill();
  ctx.fillStyle='#eef4ef';ctx.font='700 36px Manrope,Arial';ctx.textAlign='center';ctx.textBaseline='middle';
  ctx.fillText(String(name||'Игрок').slice(0,24),256,56);
  const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;return texture;
}
function createRemoteActor(info){
  const variant=String(info.id||info.username||'player').split('').reduce((sum,ch)=>sum+ch.charCodeAt(0),0);
  const group=createHumanoidRig(variant,info.name||info.companyName||'Игрок',true);
  group.userData.id=info.id;group.userData.lastX=0;group.userData.lastZ=0;
  scene.add(group);
  return group;
}
function syncRemotePlayers(list){
  const present=new Set();
  for(const info of list||[]){
    if(!info||!info.id||info.id===accountProfile?.id)continue;
    present.add(info.id);
    let actor=remoteActors.get(info.id);
    if(!actor){actor=createRemoteActor(info);remoteActors.set(info.id,actor);}
    const st=info.state||{};
    const x=Number(st.inVehicle?st.carX:st.x)||0;
    const z=Number(st.inVehicle?st.carZ:st.z)||0;
    const moved=Math.hypot(x-actor.position.x,z-actor.position.z)>.018;
    actor.userData.moving=moved&&!st.inVehicle;
    actor.position.set(x,.1,z);
    actor.rotation.y=Number(st.inVehicle?st.carRotation:st.rotation)||0;
  }
  for(const [id,actor] of remoteActors){
    if(!present.has(id)){scene.remove(actor);remoteActors.delete(id);}
  }
}
function connectMultiplayer(){
  if(!authToken)return;
  if(multiplayerSocket&&(multiplayerSocket.readyState===WebSocket.OPEN||multiplayerSocket.readyState===WebSocket.CONNECTING))return;
  const scheme=location.protocol==='https:'?'wss:':'ws:';
  const socket=new WebSocket(scheme+'//'+location.host+API_BASE+'/ws/?token='+encodeURIComponent(authToken));
  multiplayerSocket=socket;
  socket.addEventListener('message',event=>{
    let message;try{message=JSON.parse(event.data);}catch{return;}
    if(message.type==='welcome'||message.type==='snapshot')syncRemotePlayers(message.players||[]);
    if(message.type==='full')showToast('Все четыре места в игровой сессии заняты.');
    if(message.type==='unauthorized')showToast('Сессия истекла. Перезагрузи страницу и войди снова.');
  });
  socket.addEventListener('close',()=>{
    if(multiplayerSocket===socket)multiplayerSocket=null;
    clearTimeout(multiplayerRetryTimer);
    multiplayerRetryTimer=setTimeout(connectMultiplayer,4000);
  });
  socket.addEventListener('error',()=>{});
}
function sendMultiplayerState(){
  const socket=multiplayerSocket;
  if(!socket||socket.readyState!==WebSocket.OPEN)return;
  const car=state.currentVehicle;
  socket.send(JSON.stringify({
    type:'state',
    state:{
      x:player.position.x,z:player.position.z,rotation:player.rotation.y,
      inVehicle:!!state.inVehicle,
      carX:car?car.position.x:player.position.x,
      carZ:car?car.position.z:player.position.z,
      carRotation:car?vehicleWorldYaw(car):player.rotation.y,
      vehicleModel:state.ownedCarId&&state.ownedCarId.includes('hatch')?'hatch':'sedan'
    }
  }));
}

function animate(){
  requestAnimationFrame(animate);const dt=Math.min(clock.getDelta(),.035);
  if(!modalRoot.childElementCount){
    if(state.inVehicle)moveCar(dt);else movePlayer(dt);
    nearby=nearestInteraction();
    if(nearby){promptEl.classList.remove('hidden');promptText.textContent=nearby.label;}else promptEl.classList.add('hidden');
  }else{promptEl.classList.add('hidden');}
  updateCamera(dt);
  updatePedestrianTraffic(dt);
  updateMarketVisibility(dt);
  updateStaffVehicleAnimations(dt);
  adaptRenderQuality();
  shadowRefreshClock+=dt;
  if(shadowRefreshClock>=.33){sun.shadow.needsUpdate=true;shadowRefreshClock=0;}
  for(const actor of remoteActors.values())animateHumanoid(actor,dt,!!actor.userData.moving);
  networkSyncClock+=dt;
  if(networkSyncClock>=.1){networkSyncClock=0;sendMultiplayerState();}
  renderer.render(scene,camera);
  if(state.inVehicle){const sp=Math.round(Math.abs(state.currentVehicle.userData.speed||0)*3.6);document.getElementById('speed').textContent=String(sp);document.getElementById('condition').textContent=Math.round(state.carCondition)+'%';}
}
window.addEventListener('resize',()=>{camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();renderer.setSize(innerWidth,innerHeight);renderer.setPixelRatio(renderScale);});

progress.style.width='18%';
Promise.allSettled(pendingAssetLoads).then(async()=>{
  progress.style.width='100%';
  try{
    await initializeAccount();
    refreshServiceFacilityVisuals();
    connectMultiplayer();
    setTimeout(()=>{
      loading.classList.add('hidden');
      authScreen.classList.add('hidden');
      hud.classList.remove('hidden');
      updateHud();
      animate();
      if(accountProfile){
        showToast('Добро пожаловать, '+accountProfile.displayName+'! Автосалон №'+accountProfile.dealershipSlot+'.');
      }
    },350);
  }catch(error){
    loading.classList.add('hidden');
    authScreen.classList.remove('hidden');
    document.getElementById('auth-error').textContent='Не удалось подключиться к игровому серверу: '+error.message;
  }
});
window.addEventListener('beforeunload',()=>{save();});
setInterval(()=>{if(accountProfile)save();},30000);
setInterval(()=>{if(accountProfile)syncStaffOperations();},1500);
