#!/usr/bin/env node
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {
  randomUUID, randomBytes, createHash, scryptSync, timingSafeEqual
} = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 30150);
const MAX_PLAYERS = 4;
const MAX_ACCOUNTS = 4;
const SESSION_DAYS = 30;
const MAX_MESSAGES_PER_SECOND = 35;
const DATA_FILE = process.env.DATA_FILE || '/var/lib/auto-empire/state.json';

fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });

function loadStore() {
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    if (parsed && Array.isArray(parsed.users) && Array.isArray(parsed.sessions)) {
      return { users: parsed.users, sessions: parsed.sessions, auction: parsed.auction || null, scrapyard: parsed.scrapyard || null };
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      process.stderr.write('AUTO_EMPIRE_STORE_READ_ERROR=' + error.message + '\n');
    }
  }
  return { users: [], sessions: [], auction: null, scrapyard: null };
}

let store = loadStore();

function persist() {
  const tempFile = DATA_FILE + '.tmp';
  fs.writeFileSync(tempFile, JSON.stringify(store), { mode: 0o600 });
  fs.renameSync(tempFile, DATA_FILE);
  fs.chmodSync(DATA_FILE, 0o600);
}

// One-time profile migration for the explicitly requested Cobalt player.
// The predicate is intentionally identity-specific; all other player records remain untouched.
function applyCobaltAutogradProfile() {
  const match = store.users.find(user => {
    const username = String(user.username || '').trim().toLowerCase();
    const display = String(user.displayName || '').trim().toLocaleLowerCase('ru-RU');
    return username === 'cobalt' || display === 'кобальт' || display === 'cobalt';
  });
  if (!match) return;
  let changed = false;
  if (match.displayName !== 'Cobalt') { match.displayName = 'Cobalt'; changed = true; }
  if (match.companyName !== 'АураАВТОград') { match.companyName = 'АураАВТОград'; changed = true; }
  if (match.companyTag !== 'DFA') { match.companyTag = 'DFA'; changed = true; }
  if (!match.save || typeof match.save !== 'object') { match.save = initialSave(); changed = true; }
  if (Number(match.save.companyXp || 0) < 3100) { match.save.companyXp = 3100; changed = true; }
  if (Number(match.save.companyLevel || 0) < 6) { match.save.companyLevel = 6; changed = true; }
  if (Number(match.save.dealershipLevel || 0) < 6) { match.save.dealershipLevel = 6; changed = true; }
  if (changed) {
    persist();
    process.stdout.write('AUTO_EMPIRE_COBALT_PROFILE=updated\n');
  }
}
applyCobaltAutogradProfile();

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 16384) {
        reject(new Error('REQUEST_TOO_LARGE'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); }
      catch { reject(new Error('INVALID_JSON')); }
    });
    req.on('error', reject);
  });
}

function cleanText(value, maxLength, fallback = '') {
  return typeof value === 'string'
    ? value.trim().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, maxLength)
    : fallback;
}

function safeUser(user) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    companyName: user.companyName,
    companyTag: user.companyTag || '',
    dealershipSlot: user.dealershipSlot,
    createdAt: user.createdAt,
    scrapyardRevision: Number(user.scrapyardRevision) || 0,
    staffRevision: Number(user.staffRevision) || 0,
    save: user.save
  };
}

function findUserByToken(token) {
  if (typeof token !== 'string' || token.length < 24) return null;
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const session = store.sessions.find(item =>
    item.tokenHash === tokenHash && item.expiresAt > Date.now()
  );
  if (!session) return null;
  return store.users.find(user => user.id === session.userId) || null;
}

function authUser(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  return findUserByToken(token);
}

function issueSession(user) {
  const token = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const now = Date.now();
  store.sessions = store.sessions.filter(item => item.expiresAt > now && item.userId !== user.id);
  store.sessions.push({
    tokenHash,
    userId: user.id,
    expiresAt: now + SESSION_DAYS * 24 * 60 * 60 * 1000
  });
  persist();
  return token;
}

function initialSave() {
  return {
    cash: 100000,
    reputation: 0,
    sales: 0,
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
    staffVehicleHistory: [],
    staffVehicleHistoryMigrated: false,
    staffAutomation: { procurement: true, service: true, sales: true, logistics: true, finance: true },
    staffAutomationNextAt: {},
    staffAutoAssignedProcurement: false,
    staffLog: [],
    staffInbox: [],
    activeInventoryId: null,
    activeVehicleData: null,
    carOwned: false,
    carSold: false,
    carListed: false,
    carPrice: 92000,
    carCondition: 66,
    engineCondition: 72,
    bodyCondition: 61,
    ownedCarId: null,
    customerReady: false,
    tutorialStep: 0,
    muted: false
  };
}

function normalizeSave(input, previous) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return previous;
  const next = { ...previous };
  const budgetPctInput = Number(input.staffProcurementBudgetPct ?? previous.staffProcurementBudgetPct ?? 70);
  const marginPctInput = Number(input.staffTargetMarginPct ?? previous.staffTargetMarginPct ?? 30);
  next.staffProcurementBudgetPct = Number.isFinite(budgetPctInput) ? Math.round(Math.max(5, Math.min(100, budgetPctInput)) * 10) / 10 : 70;
  next.staffTargetMarginPct = Number.isFinite(marginPctInput) ? Math.round(Math.max(5, Math.min(150, marginPctInput)) * 10) / 10 : 30;
  const serviceEmployeeSlots = Number(input.serviceEmployeeSlots ?? previous.serviceEmployeeSlots ?? 4);
  const serviceToolLevel = Number(input.serviceToolLevel ?? previous.serviceToolLevel ?? 1);
  const serviceLiftCount = Number(input.serviceLiftCount ?? previous.serviceLiftCount ?? 1);
  next.serviceEmployeeSlots = Number.isFinite(serviceEmployeeSlots) ? Math.round(Math.max(4, Math.min(10, serviceEmployeeSlots)) / 2) * 2 : 4;
  next.serviceToolLevel = Number.isFinite(serviceToolLevel) ? Math.round(Math.max(1, Math.min(5, serviceToolLevel))) : 1;
  next.serviceLiftCount = Number.isFinite(serviceLiftCount) ? Math.round(Math.max(1, Math.min(10, serviceLiftCount))) : 1;
  const numeric = [
    'cash', 'reputation', 'sales', 'totalProfit', 'dealCost', 'companyXp',
    'companyLevel', 'dealershipLevel', 'carPrice', 'carCondition',
    'engineCondition', 'bodyCondition', 'tutorialStep'
  ];
  for (const key of numeric) {
    if (Number.isFinite(Number(input[key]))) {
      const min = key === 'cash' ? 0 : key.endsWith('Condition') ? 0 : 0;
      const max = key === 'cash' ? 1000000000 : key.endsWith('Condition') ? 100 : (key === 'companyLevel' || key === 'dealershipLevel') ? 100 : 1000000000;
      next[key] = Math.max(min, Math.min(max, Number(input[key])));
    }
  }
  for (const key of ['carOwned', 'carSold', 'carListed', 'customerReady', 'muted']) {
    if (typeof input[key] === 'boolean') next[key] = input[key];
  }
  if (input.ownedCarId === null || typeof input.ownedCarId === 'string') {
    next.ownedCarId = cleanText(input.ownedCarId || '', 64) || null;
  }
  if (input.activeInventoryId === null || typeof input.activeInventoryId === 'string') {
    next.activeInventoryId = cleanText(input.activeInventoryId || '', 96) || null;
  }
  if (input.activeVehicleData === null) {
    next.activeVehicleData = null;
  } else if (input.activeVehicleData && typeof input.activeVehicleData === 'object' && !Array.isArray(input.activeVehicleData)) {
    const raw = input.activeVehicleData;
    const allowedAssets = new Set([
      'vw-golf-r-mk6.glb', 'volkswagen-passat-b55.glb', 'bmw-m140i-f20.glb',
      'bmw-525i-e60.glb', 'mercedes-e-w212.glb', 'bmw-m4-g82.glb',
      'audi-r8.glb','bugatti-chiron.glb','koenigsegg-jesko.glb','nissan-gtr-r35.glb',
      'nissan-gtr-r34.glb','toyota-supra-a90.glb',
      'executive-sedan.glb','sport-sedan.glb','boxy-off-roader.glb','luxury-suv.glb',
      'rear-engine-sports-coupe.glb','grand-tourer.glb','muscle-coupe.glb','hot-hatchback.glb',
      'wedge-supercar.glb','electric-hypercar.glb','american-v8-supercar.glb',
      'luxury-limousine.glb','retro-city-car.glb','electric-fastback.glb','mid-engine-supercar.glb',
      'gt-race-supercar.glb','electric-super-gt.glb','v12-grand-tourer.glb',
      'front-engine-track-supercar.glb','four-door-super-saloon.glb','super-suv.glb',
      'skoda-octavia-a5-combi.glb','volkswagen-beetle.glb','subaru-wrx-sti.glb','chevrolet-caprice.glb',
      'delorean-dmc-12.glb','citroen-2cv.glb','jaguar-e-type.glb','mclaren-p1.glb','classic-mini.glb',
      'ford-mustang-2005.glb','dodge-charger.glb','sedan.glb','hatch.glb','truck.glb'
    ]);
    const asset = cleanText(raw.asset, 80);
    if (allowedAssets.has(asset)) {
      const safeNumber = (value, fallback, min, max) => {
        const number = Number(value);
        return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
      };
      next.activeVehicleData = {
        baseId: cleanText(raw.baseId, 64),
        name: cleanText(raw.name, 80, 'Автомобиль'),
        year: cleanText(raw.year, 40),
        body: cleanText(raw.body, 80, 'Седан'),
        category: cleanText(raw.category, 24, 'Эконом'),
        asset,
        price: safeNumber(raw.price, 0, 0, 1000000000),
        resale: safeNumber(raw.resale, 0, 0, 1000000000),
        condition: safeNumber(raw.condition, 60, 0, 100),
        engine: safeNumber(raw.engine, 60, 0, 100),
        bodyCondition: safeNumber(raw.bodyCondition, 60, 0, 100),
        estimatedRepair: safeNumber(raw.estimatedRepair, 0, 0, 1000000000),
        repairRequired: raw.repairRequired === true,
        source: ['market', 'auction', 'scrapyard', 'staff-purchase'].includes(raw.source) ? raw.source : 'market',
        rotationY: safeNumber(raw.rotationY, 0, -6.3, 6.3),
        width: safeNumber(raw.width, 1.9, 1, 3.2),
        length: safeNumber(raw.length, 4.6, 3, 7.5),
        wheelAxis: ['x', 'y', 'z'].includes(raw.wheelAxis) ? raw.wheelAxis : 'x'
      };
    }
  }
  if (Array.isArray(input.ownedCars)) next.ownedCars = input.ownedCars.slice(0, 100);
  next.staffProcurementRecentModels = Array.isArray(input.staffProcurementRecentModels)
    ? input.staffProcurementRecentModels.filter(id => typeof id === 'string').slice(-5)
    : (Array.isArray(previous.staffProcurementRecentModels) ? previous.staffProcurementRecentModels.slice(-5) : []);
  if (Array.isArray(input.staff)) next.staff = input.staff.slice(0, 30).map((employee, index) => ({
    id: cleanText(employee?.id, 96, 'staff-' + index),
    name: cleanText(employee?.name, 64, 'Сотрудник'),
    department: ['procurement', 'service', 'sales', 'logistics', 'finance'].includes(employee?.department) ? employee.department : 'sales',
    xp: Math.max(0, Math.min(100000, Number(employee?.xp) || 0)),
    skill: Math.max(1, Math.min(3, Number(employee?.skill) || 1)),
    isHead: employee?.isHead === true,
    trait: cleanText(employee?.trait, 80, 'Универсальный специалист')
  }));
  const automation = input.staffAutomation && typeof input.staffAutomation === 'object'
    ? input.staffAutomation
    : (previous.staffAutomation || {});
  next.staffAutomation = {
    procurement: automation.procurement !== false,
    service: automation.service !== false,
    sales: automation.sales !== false,
    logistics: automation.logistics !== false,
    finance: automation.finance !== false
  };
  next.staffAutoAssignedProcurement = input.staffAutoAssignedProcurement === true || previous.staffAutoAssignedProcurement === true;
  // Negotiation inbox is server-owned; ordinary saves must never erase pending offers.
  next.staffInbox = Array.isArray(previous.staffInbox) ? previous.staffInbox : [];
  if (Array.isArray(input.staffLog)) next.staffLog = input.staffLog.slice(0, 50).map(item => ({
    id: cleanText(item?.id, 64),
    at: Number(item?.at) || Date.now(),
    type: cleanText(item?.type, 24),
    text: cleanText(item?.text, 180),
    amount: Math.max(0, Number(item?.amount) || 0),
    profit: Number(item?.profit) || 0
  }));
  const nextAt = input.staffAutomationNextAt && typeof input.staffAutomationNextAt === 'object'
    ? input.staffAutomationNextAt
    : (previous.staffAutomationNextAt || {});
  next.staffAutomationNextAt = {};
  for (const key of ['procurement', 'service', 'sales', 'logistics', 'finance']) {
    next.staffAutomationNextAt[key] = Math.max(0, Number(nextAt[key]) || 0);
  }
  return next;
}

const auctionStock = [
  { id: 'golf-v', name: 'Volkswagen Golf V', category: 'Эконом', market: 480000 },
  { id: 'focus-3', name: 'Ford Focus III', category: 'Эконом', market: 620000 },
  { id: 'octavia-a5', name: 'Skoda Octavia A5 Combi', category: 'Эконом', market: 980000 },
  { id: 'passat-b7', name: 'Volkswagen Passat B7', category: 'Бизнес', market: 1450000 },
  { id: 'bmw-e60', name: 'BMW 525i E60', category: 'Бизнес', market: 1250000 },
  { id: 'mercedes-w212', name: 'Mercedes-Benz E-Class W212', category: 'Бизнес', market: 1950000 },
  { id: 'audi-a6', name: 'Audi A6 C7', category: 'Бизнес', market: 2150000 },
  { id: 'volkswagen-beetle', name: 'Volkswagen Beetle', category: 'Эконом', market: 88000 },
  { id: 'subaru-wrx-sti', name: 'Subaru Impreza WRX STI', category: 'Бизнес', market: 930000 },
  { id: 'chevrolet-caprice', name: 'Chevrolet Caprice Classic', category: 'Бизнес', market: 345000 },
  { id: 'delorean-dmc-12', name: 'DeLorean DMC-12', category: 'Премиум', market: 4600000 },
  { id: 'citroen-2cv', name: 'Citroën 2CV', category: 'Эконом', market: 105000 },
  { id: 'jaguar-e-type', name: 'Jaguar E-Type', category: 'Премиум', market: 3900000 },
  { id: 'mclaren-p1', name: 'McLaren P1', category: 'Гиперкар', market: 83000000 },
  { id: 'classic-mini', name: 'Classic Mini', category: 'Эконом', market: 120000 }
];

function roundMoney(value) {
  return Math.max(1000, Math.round(value / 1000) * 1000);
}


const staffVehicleStock = [
  { id: 'golf-v', name: 'Volkswagen Golf R Mk6', category: 'Эконом', market: 92000, buy: 60000 },
  { id: 'passat-b55', name: 'Volkswagen Passat B5.5', category: 'Эконом', market: 125000, buy: 78000 },
  { id: 'bmw-m140i', name: 'BMW M140i F20', category: 'Бизнес', market: 260000, buy: 185000 },
  { id: 'bmw-e60', name: 'BMW 525i E60', category: 'Бизнес', market: 218000, buy: 145000 },
  { id: 'mercedes-w212', name: 'Mercedes-Benz E-Class W212', category: 'Бизнес', market: 340000, buy: 235000 },
  { id: 'bmw-m4', name: 'BMW M4 CS G82', category: 'Премиум', market: 1280000, buy: 920000 },
  { id: 'audi-r8', name: 'Audi R8 V10', category: 'Премиум', market: 2450000, buy: 1800000 },
  { id: 'nissan-gtr-r35', name: 'Nissan GT-R R35', category: 'Премиум', market: 1300000, buy: 850000 },
  { id: 'ford-mustang-gt', name: 'Ford Mustang GT', category: 'Бизнес', market: 640000, buy: 420000 },
  { id: 'dodge-charger', name: 'Dodge Charger V8', category: 'Бизнес', market: 790000, buy: 520000 },
  { id: 'bugatti-chiron', name: 'Bugatti Chiron Super Sport 300+', category: 'Гиперкар', market: 16500000, buy: 12000000 },
  { id: 'koenigsegg-jesko', name: 'Koenigsegg Jesko Attack', category: 'Гиперкар', market: 34000000, buy: 25000000 },
  { id: 'nissan-gtr-r34', name: 'Nissan Skyline GT-R R34', category: 'Премиум', market: 1650000, buy: 1080000 },
  { id: 'toyota-supra-a90', name: 'Toyota GR Supra A90', category: 'Премиум', market: 4200000, buy: 2850000 },
  { id: 'executive-sedan', name: 'Executive Sedan', category: 'Бизнес', market: 260000, buy: 175000 },
  { id: 'sport-sedan', name: 'Sport Sedan', category: 'Бизнес', market: 390000, buy: 260000 },
  { id: 'boxy-off-roader', name: 'Boxy Off-Roader 4x4', category: 'Бизнес', market: 690000, buy: 470000 },
  { id: 'luxury-suv', name: 'Luxury SUV', category: 'Премиум', market: 1850000, buy: 1200000 },
  { id: 'rear-engine-sports-coupe', name: 'Rear-Engine Sports Coupe', category: 'Премиум', market: 2100000, buy: 1450000 },
  { id: 'grand-tourer', name: 'Grand Tourer V12', category: 'Премиум', market: 2200000, buy: 1500000 },
  { id: 'muscle-coupe', name: 'Muscle Coupe V8', category: 'Бизнес', market: 1250000, buy: 840000 },
  { id: 'hot-hatchback', name: 'Hot Hatchback', category: 'Бизнес', market: 295000, buy: 190000 },
  { id: 'wedge-supercar', name: 'Wedge Supercar', category: 'Гиперкар', market: 7000000, buy: 4800000 },
  { id: 'electric-hypercar', name: 'Electric Hypercar', category: 'Гиперкар', market: 12000000, buy: 8500000 },
  { id: 'american-v8-supercar', name: 'American V8 Supercar', category: 'Гиперкар', market: 6000000, buy: 4000000 },
  { id: 'luxury-limousine', name: 'Luxury Limousine', category: 'Премиум', market: 2400000, buy: 1650000 },
  { id: 'retro-city-car', name: 'Retro City Car', category: 'Эконом', market: 85000, buy: 52000 },
  { id: 'electric-fastback', name: 'Electric Fastback', category: 'Бизнес', market: 720000, buy: 490000 },
  { id: 'mid-engine-supercar', name: 'Mid-Engine Supercar', category: 'Гиперкар', market: 6500000, buy: 4400000 },
  { id: 'gt-race-supercar', name: 'GT Race Supercar', category: 'Гиперкар', market: 7200000, buy: 4900000 },
  { id: 'electric-super-gt', name: 'Electric Super GT', category: 'Премиум', market: 2800000, buy: 1900000 },
  { id: 'v12-grand-tourer', name: 'V12 Grand Tourer', category: 'Премиум', market: 3300000, buy: 2250000 },
  { id: 'front-engine-track-supercar', name: 'Front-Engine Track Supercar', category: 'Гиперкар', market: 5800000, buy: 3900000 },
  { id: 'four-door-super-saloon', name: 'Four-Door Super Saloon', category: 'Премиум', market: 1950000, buy: 1300000 },
  { id: 'super-suv', name: 'Super SUV', category: 'Премиум', market: 2500000, buy: 1700000 },
  { id: 'skoda-octavia-a5-combi', name: 'Skoda Octavia A5 Combi', category: 'Эконом', market: 148000, buy: 98000 },
  { id: 'volkswagen-beetle', name: 'Volkswagen Beetle', category: 'Эконом', market: 88000, buy: 55000 },
  { id: 'subaru-wrx-sti', name: 'Subaru Impreza WRX STI', category: 'Бизнес', market: 930000, buy: 640000 },
  { id: 'chevrolet-caprice', name: 'Chevrolet Caprice Classic', category: 'Бизнес', market: 345000, buy: 220000 },
  { id: 'delorean-dmc-12', name: 'DeLorean DMC-12', category: 'Премиум', market: 4600000, buy: 3200000 },
  { id: 'citroen-2cv', name: 'Citroën 2CV', category: 'Эконом', market: 105000, buy: 68000 },
  { id: 'jaguar-e-type', name: 'Jaguar E-Type', category: 'Премиум', market: 3900000, buy: 2800000 },
  { id: 'mclaren-p1', name: 'McLaren P1', category: 'Гиперкар', market: 83000000, buy: 60000000 },
  { id: 'classic-mini', name: 'Classic Mini', category: 'Эконом', market: 120000, buy: 75000 }
];
const staffDepartmentIds = ['procurement', 'service', 'sales', 'logistics', 'finance'];
const staffExperienceLevel = xp => {
  const thresholds = [0, 100, 260, 480, 760, 1100];
  let level = 1;
  for (let i = 1; i < thresholds.length; i++) if (Number(xp) >= thresholds[i]) level = i + 1;
  return level;
};
function staffTeam(save, department) {
  return (Array.isArray(save.staff) ? save.staff : []).filter(employee => employee.department === department);
}
function staffPower(team) {
  if (!team.length) return 0;
  return team.reduce((sum, employee) =>
    sum + staffExperienceLevel(employee.xp) * 0.7 + Number(employee.skill || 1) * 0.45 + (employee.isHead ? 0.8 : 0), 0);
}
function addStaffLog(save, type, text, amount = 0, profit = 0) {
  save.staffLog = Array.isArray(save.staffLog) ? save.staffLog : [];
  save.staffLog.unshift({ id: randomUUID(), at: Date.now(), type, text, amount: Math.round(amount), profit: Math.round(profit) });
  save.staffLog = save.staffLog.slice(0, 50);
}
function grantStaffXp(save, department, amount) {
  for (const employee of staffTeam(save, department)) {
    employee.xp = Math.min(100000, (Number(employee.xp) || 0) + Math.round(amount * (employee.isHead ? 1.2 : 1)));
  }
}
function applyCompanyExperience(save, amount) {
  save.companyXp = Math.max(0, Number(save.companyXp) || 0) + amount;
  const thresholds = [0, 250, 650, 1250, 2050, 3100];
  for (let level = 7; level <= 100; level++) thresholds.push(thresholds[thresholds.length - 1] + 1000 + (level - 7) * 60);
  let level = 1;
  for (let i = 1; i < thresholds.length; i++) if (save.companyXp >= thresholds[i]) level = i + 1;
  save.companyLevel = level;
  save.dealershipLevel = level;
}
function ensureStaffInbox(save) {
  save.staffInbox = Array.isArray(save.staffInbox) ? save.staffInbox : [];
  return save.staffInbox;
}
function addStaffSms(thread, from, text) {
  thread.messages = Array.isArray(thread.messages) ? thread.messages : [];
  thread.messages.push({
    id: randomUUID(),
    at: Date.now(),
    from,
    text: cleanText(String(text || ''), 260)
  });
  thread.messages = thread.messages.slice(-30);
  thread.updatedAt = Date.now();
}
function createStaffSmsDeal(save, data) {
  const inbox = ensureStaffInbox(save);
  const thread = {
    id: randomUUID(),
    kind: data.kind,
    status: 'pending',
    contactName: cleanText(data.contactName, 64, 'Сотрудник'),
    subject: cleanText(data.subject, 100, 'Согласование сделки'),
    model: cleanText(data.model, 80, 'Автомобиль'),
    amount: roundMoney(data.amount),
    marginPct: Math.round(Number(data.marginPct) * 10) / 10,
    offer: data.offer,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    messages: []
  };
  inbox.unshift(thread);
  save.staffInbox = inbox.slice(0, 30);
  addStaffSms(thread, 'contact', data.firstMessage);
  return thread;
}
function staffMarginPercent(revenue, cost) {
  const base = Math.max(0, Number(cost) || 0);
  return base > 0 ? ((Number(revenue) - base) / base) * 100 : 100;
}
function ensureStaffVehicleHistory(save) {
  let changed = false;
  save.staffVehicleHistory = Array.isArray(save.staffVehicleHistory) ? save.staffVehicleHistory : [];
  if (!save.staffVehicleHistoryMigrated) {
    const logs = (Array.isArray(save.staffLog) ? save.staffLog : []).slice().reverse();
    for (const log of logs) {
      const text = String(log?.text || '');
      if (log?.type === 'purchase') {
        const match = text.match(/^Закупки приобрели (.+?) за ([\d\s]+) ₽/);
        if (!match) continue;
        const amount = Number(match[2].replace(/\D/g, '')) || 0;
        save.staffVehicleHistory.push({
          id: 'legacy-' + String(log.id || randomUUID()),
          carId: null,
          model: match[1],
          purchasedAt: Number(log.at) ? new Date(Number(log.at)).toISOString() : null,
          purchasePrice: amount,
          repairSpent: 0,
          soldAt: null,
          salePrice: null,
          profit: null,
          status: 'В автопарке',
          legacy: true
        });
        changed = true;
      } else if (log?.type === 'sale') {
        const match = text.match(/^Продажи реализовали (.+?) за ([\d\s]+) ₽/);
        if (!match) continue;
        const amount = Number(match[2].replace(/\D/g, '')) || 0;
        let record = save.staffVehicleHistory.find(item => item.model === match[1] && !item.soldAt);
        if (!record) {
          record = {
            id: 'legacy-sale-' + String(log.id || randomUUID()),
            carId: null,
            model: match[1],
            purchasedAt: null,
            purchasePrice: null,
            repairSpent: null,
            legacy: true
          };
          save.staffVehicleHistory.push(record);
        }
        record.soldAt = Number(log.at) ? new Date(Number(log.at)).toISOString() : null;
        record.salePrice = amount;
        record.profit = Number.isFinite(Number(log.profit)) ? Number(log.profit) : null;
        record.status = 'Продан';
        changed = true;
      }
    }
    save.staffVehicleHistoryMigrated = true;
    changed = true;
  }
  for (const car of (Array.isArray(save.ownedCars) ? save.ownedCars : [])) {
    if (!car?.staffManaged) continue;
    let record = save.staffVehicleHistory.find(item => item.carId === car.id || item.id === car.id);
    if (!record) {
      record = save.staffVehicleHistory.find(item => !item.carId && !item.soldAt && item.model === car.model);
      if (record) {
        record.carId = car.id;
        record.purchasedAt = record.purchasedAt || car.purchasedAt || null;
        record.purchasePrice = Number(car.purchasePrice) || Number(record.purchasePrice) || 0;
        record.status = 'В автопарке';
      }
    }
    if (!record) {
      record = {
        id: car.id,
        carId: car.id,
        model: car.model || 'Автомобиль',
        category: car.category || '',
        purchasedAt: car.purchasedAt || null,
        purchasePrice: Number(car.purchasePrice) || 0,
        repairSpent: Number(car.repairSpent) || 0,
        soldAt: null,
        salePrice: null,
        profit: null,
        status: car.businessStatus === 'ready-for-sale' ? 'Готов к продаже' : 'В автопарке'
      };
      save.staffVehicleHistory.push(record);
      changed = true;
    } else {
      record.category = record.category || car.category || '';
      record.repairSpent = Number(car.repairSpent) || Number(record.repairSpent) || 0;
      if (!record.purchasedAt && car.purchasedAt) record.purchasedAt = car.purchasedAt;
      if (record.purchasePrice == null) record.purchasePrice = Number(car.purchasePrice) || 0;
    }
  }
  if (save.staffVehicleHistory.length > 500) {
    save.staffVehicleHistory = save.staffVehicleHistory.slice(-500);
    changed = true;
  }
  return changed;
}
function recordStaffVehiclePurchase(save, car, now) {
  ensureStaffVehicleHistory(save);
  const existing = save.staffVehicleHistory.find(item => item.carId === car.id || item.id === car.id);
  if (existing) return existing;
  const record = {
    id: car.id,
    carId: car.id,
    model: car.model || 'Автомобиль',
    category: car.category || '',
    purchasedAt: car.purchasedAt || new Date(now).toISOString(),
    purchasePrice: Number(car.purchasePrice) || 0,
    repairSpent: 0,
    soldAt: null,
    salePrice: null,
    profit: null,
    status: 'В автопарке'
  };
  save.staffVehicleHistory.unshift(record);
  save.staffVehicleHistory = save.staffVehicleHistory.slice(0, 500);
  return record;
}
function completeStaffSale(save, car, salePrice, now) {
  const amount = roundMoney(salePrice);
  const totalCost = Number(car.purchasePrice || 0) + Number(car.repairSpent || 0);
  const profit = amount - totalCost;
  ensureStaffVehicleHistory(save);
  let historyRecord = save.staffVehicleHistory.find(item => item.carId === car.id || item.id === car.id);
  if (!historyRecord) historyRecord = recordStaffVehiclePurchase(save, car, now);
  historyRecord.model = car.model || historyRecord.model;
  historyRecord.category = car.category || historyRecord.category || '';
  historyRecord.purchasedAt = historyRecord.purchasedAt || car.purchasedAt || null;
  historyRecord.purchasePrice = Number(car.purchasePrice) || Number(historyRecord.purchasePrice) || 0;
  historyRecord.repairSpent = Number(car.repairSpent) || 0;
  historyRecord.soldAt = new Date(now).toISOString();
  historyRecord.salePrice = amount;
  historyRecord.profit = profit;
  historyRecord.totalCost = totalCost;
  historyRecord.status = 'Продан';
  save.cash = (Number(save.cash) || 0) + amount;
  save.totalProfit = (Number(save.totalProfit) || 0) + profit;
  save.sales = (Number(save.sales) || 0) + 1;
  save.ownedCars = save.ownedCars.filter(item => item.id !== car.id);
  grantStaffXp(save, 'sales', 28);
  grantStaffXp(save, 'finance', 12);
  applyCompanyExperience(save, 30);
  addStaffLog(save, 'sale', 'Продажи реализовали ' + car.model + ' за ' + amount + ' ₽. ' + (profit >= 0 ? 'Прибыль: ' : 'Убыток: ') + Math.abs(profit) + ' ₽.', amount, profit);
  return { amount, profit, totalCost, at: now };
}
function staffRouteArrivalAt(save, now) {
  const routeStatuses = new Set(['in-transit','to-service','moving-to-lift','returning-to-showroom']);
  const queued = (Array.isArray(save.ownedCars) ? save.ownedCars : []).filter(car =>
    car.staffManaged && routeStatuses.has(car.businessStatus)
  ).length;
  return now + 18000 * (queued + 1);
}
function ensureStaffParkingSlots(save) {
  const cars = Array.isArray(save.ownedCars) ? save.ownedCars : [];
  const occupied = new Set(save.carOwned && !save.carSold ? [0] : []);
  let changed = false;
  for (const car of cars) {
    if (!car.staffManaged || !Number.isInteger(Number(car.parkingSlot)) || Number(car.parkingSlot) < 0) continue;
    const slot = Number(car.parkingSlot);
    if (!occupied.has(slot)) occupied.add(slot);
    else { delete car.parkingSlot; changed = true; }
  }
  for (const car of cars) {
    if (!car.staffManaged || (Number.isInteger(Number(car.parkingSlot)) && Number(car.parkingSlot) >= 0)) continue;
    let slot = 0;
    while (occupied.has(slot)) slot++;
    car.parkingSlot = slot;
    occupied.add(slot);
    changed = true;
  }
  return changed;
}
function nextStaffParkingSlot(save) {
  ensureStaffParkingSlots(save);
  const occupied = new Set(save.carOwned && !save.carSold ? [0] : []);
  for (const car of (Array.isArray(save.ownedCars) ? save.ownedCars : [])) {
    if (car.staffManaged && Number.isInteger(Number(car.parkingSlot)) && Number(car.parkingSlot) >= 0) occupied.add(Number(car.parkingSlot));
  }
  let slot = 0;
  while (occupied.has(slot)) slot++;
  return slot;
}
const SERVICE_REPAIR_DURATION_MS = 30_000;

function startServiceRepair(car, now) {
  car.serviceStartedAt = now;
  car.serviceWorkDuration = SERVICE_REPAIR_DURATION_MS;
  car.serviceCompleteAt = now + SERVICE_REPAIR_DURATION_MS;
  car.serviceWaitingForBudget = false;
  delete car.repairBudgetWarningAt;
}

function readServiceSlot(value, limit) {
  if (value === null || value === undefined || value === '') return null;
  const slot = Number(value);
  return Number.isInteger(slot) && slot >= 0 && slot < limit ? slot : null;
}
function nextServiceQueueSlot(save) {
  const used = new Set((Array.isArray(save.ownedCars) ? save.ownedCars : [])
    .filter(car => car.staffManaged && ['to-service','service-queue'].includes(car.businessStatus))
    .map(car => readServiceSlot(car.serviceQueueSlot, 10)).filter(slot => slot !== null));
  for (let slot = 0; slot < 10; slot++) if (!used.has(slot)) return slot;
  return null;
}
function nextFreeServiceLift(save) {
  const count = Math.max(1,Math.min(10,Number(save.serviceLiftCount)||1));
  const used = new Set((Array.isArray(save.ownedCars) ? save.ownedCars : [])
    .filter(car => car.staffManaged && ['to-service','moving-to-lift','in-service','returning-to-showroom'].includes(car.businessStatus))
    .map(car => readServiceSlot(car.serviceBaySlot, count)).filter(slot => slot !== null));
  for (let slot=0;slot<count;slot++) if (!used.has(slot)) return slot;
  return null;
}
function promoteServiceQueue(save,now) {
  let changed=false;
  for (;;) {
    const freeLift=nextFreeServiceLift(save);
    if(freeLift===null)break;
    const queued=(Array.isArray(save.ownedCars)?save.ownedCars:[])
      .filter(car=>car.staffManaged&&car.businessStatus==='service-queue')
      .sort((a,b)=>(Number(a.serviceQueueEnteredAt)||0)-(Number(b.serviceQueueEnteredAt)||0))[0];
    if(!queued)break;
    queued.businessStatus='moving-to-lift';
    queued.serviceQueueOriginSlot=readServiceSlot(queued.serviceQueueSlot,10)??0;
    queued.serviceBaySlot=freeLift;
    delete queued.serviceQueueSlot;
    queued.serviceArrivalAt=now+2500;
    addStaffLog(save,'service-queue',queued.model+' дождался свободного подъёмника. Выезжает из очереди к подъёмнику №'+(freeLift+1)+'.',0,0);
    changed=true;
  }
  return changed;
}
function normalizeServiceAssignments(save, now = Date.now()) {
  const cars = (Array.isArray(save.ownedCars) ? save.ownedCars : [])
    .filter(car => car && car.staffManaged === true);
  const activeStatuses = new Set(['to-service', 'service-queue', 'moving-to-lift', 'in-service', 'returning-to-showroom']);
  const liftCount = Math.max(1, Math.min(10, Number(save.serviceLiftCount) || 1));
  const usedLifts = new Set();
  const waiting = [];
  let changed = false;

  for (const car of cars) {
    if (activeStatuses.has(car.businessStatus)) continue;
    if (car.serviceBaySlot !== undefined) { delete car.serviceBaySlot; changed = true; }
    if (car.serviceQueueSlot !== undefined) { delete car.serviceQueueSlot; changed = true; }
    if (car.serviceStartedAt !== undefined) { delete car.serviceStartedAt; changed = true; }
    if (car.serviceWaitingForBudget !== undefined) { delete car.serviceWaitingForBudget; changed = true; }
  }

  const liftCandidates = cars
    .filter(car => activeStatuses.has(car.businessStatus) && car.businessStatus !== 'service-queue')
    .sort((a, b) => {
      const rank = status => status === 'in-service' ? 0 : status === 'moving-to-lift' ? 1 : 2;
      const priority = rank(a.businessStatus) - rank(b.businessStatus);
      if (priority) return priority;
      return (Number(a.serviceQueueEnteredAt || a.serviceArrivalAt) || 0) -
        (Number(b.serviceQueueEnteredAt || b.serviceArrivalAt) || 0);
    });

  for (const car of liftCandidates) {
    const lift = readServiceSlot(car.serviceBaySlot, liftCount);
    const queue = readServiceSlot(car.serviceQueueSlot, 10);
    if (lift !== null && !usedLifts.has(lift)) {
      usedLifts.add(lift);
      if (Number(car.serviceBaySlot) !== lift) { car.serviceBaySlot = lift; changed = true; }
      if (car.serviceQueueSlot !== undefined) { delete car.serviceQueueSlot; changed = true; }
      if (car.businessStatus === 'in-service' && !Number(car.serviceStartedAt)) {
        const oldDuration = Math.max(7000, Number(car.serviceWorkDuration) || 18000);
        const oldCompleteAt = Number(car.serviceCompleteAt) || 0;
        const inferredStartedAt = oldCompleteAt > 0 ? oldCompleteAt - oldDuration : now;
        car.serviceStartedAt = inferredStartedAt > 0 ? inferredStartedAt : now;
        car.serviceWorkDuration = SERVICE_REPAIR_DURATION_MS;
        car.serviceCompleteAt = car.serviceStartedAt + SERVICE_REPAIR_DURATION_MS;
        changed = true;
      }
      continue;
    }
    if (car.serviceBaySlot !== undefined) { delete car.serviceBaySlot; changed = true; }

    // A car already assigned to a queue space keeps that reservation.
    if (car.businessStatus === 'to-service' && queue !== null) {
      waiting.push(car);
      continue;
    }

    // A newly scheduled trip can reserve a free lift before it starts driving.
    if (car.businessStatus === 'to-service' && queue === null) {
      let freeLift = null;
      for (let slot = 0; slot < liftCount; slot++) {
        if (!usedLifts.has(slot)) { freeLift = slot; break; }
      }
      if (freeLift !== null) {
        car.serviceBaySlot = freeLift;
        usedLifts.add(freeLift);
        changed = true;
        continue;
      }
    }
    waiting.push(car);
  }

  for (const car of cars.filter(item => item.businessStatus === 'service-queue')) {
    if (car.serviceBaySlot !== undefined) { delete car.serviceBaySlot; changed = true; }
    if (car.serviceQueueOriginSlot !== undefined) { delete car.serviceQueueOriginSlot; changed = true; }
    waiting.push(car);
  }

  waiting.sort((a, b) =>
    (Number(a.serviceQueueEnteredAt || a.serviceArrivalAt) || 0) -
    (Number(b.serviceQueueEnteredAt || b.serviceArrivalAt) || 0));

  const usedQueueSlots = new Set();
  for (const car of waiting) {
    let queue = readServiceSlot(car.serviceQueueSlot, 10);
    if (queue === null || usedQueueSlots.has(queue)) {
      queue = null;
      for (let slot = 0; slot < 10; slot++) {
        if (!usedQueueSlots.has(slot)) { queue = slot; break; }
      }
    }

    if (queue === null) {
      if (car.businessStatus !== 'needs-repair') {
        car.businessStatus = 'needs-repair';
        car.serviceCompleteAt = 0;
        car.serviceArrivalAt = 0;
        car.serviceFallbackAt = 0;
        changed = true;
      }
      if (car.serviceBaySlot !== undefined) { delete car.serviceBaySlot; changed = true; }
      if (car.serviceQueueSlot !== undefined) { delete car.serviceQueueSlot; changed = true; }
      continue;
    }

    usedQueueSlots.add(queue);
    if (Number(car.serviceQueueSlot) !== queue) { car.serviceQueueSlot = queue; changed = true; }
    if (car.serviceBaySlot !== undefined) { delete car.serviceBaySlot; changed = true; }
    if (car.businessStatus === 'moving-to-lift' || car.businessStatus === 'in-service') {
      car.businessStatus = 'service-queue';
      car.serviceQueueEnteredAt = Number(car.serviceQueueEnteredAt) || now;
      car.serviceCompleteAt = 0;
      if (car.serviceQueueOriginSlot !== undefined) delete car.serviceQueueOriginSlot;
      if (car.serviceStartedAt !== undefined) delete car.serviceStartedAt;
      if (car.serviceWaitingForBudget !== undefined) delete car.serviceWaitingForBudget;
      car.serviceArrivalAt = 0;
      car.serviceFallbackAt = 0;
      changed = true;
    }
  }
  return changed;
}

function initializeStaffRouteFallbacks(save, now) {
  let queued = 0;
  let changed = false;
  const routeStatuses = new Set(['in-transit', 'to-service', 'returning-to-showroom']);
  for (const car of (Array.isArray(save.ownedCars) ? save.ownedCars : [])) {
    if (!car.staffManaged || !routeStatuses.has(car.businessStatus)) continue;
    queued += 1;
    const predictedArrival = now + 18000 * queued;
    if (car.businessStatus === 'in-transit' && !Number(car.deliveryFallbackAt)) {
      car.deliveredAt = predictedArrival;
      car.deliveryFallbackAt = predictedArrival + 120000;
      changed = true;
    } else if (car.businessStatus === 'to-service' && !Number(car.serviceFallbackAt)) {
      car.serviceArrivalAt = predictedArrival;
      car.serviceFallbackAt = predictedArrival + 120000;
      changed = true;
    } else if (car.businessStatus === 'returning-to-showroom' && !Number(car.returnFallbackAt)) {
      car.returnAt = predictedArrival;
      car.returnFallbackAt = predictedArrival + 120000;
      changed = true;
    }
  }
  return changed;
}
function completeStaffPurchase(save, offer, purchasePrice, now) {
  const amount = roundMoney(purchasePrice);
  const routeArrivalAt = staffRouteArrivalAt(save, now);
  const parkingSlot = nextStaffParkingSlot(save);
  const car = {
    id: offer.vehicleId + '-staff-' + randomUUID().slice(0, 8),
    vehicleId: offer.vehicleId,
    model: offer.model,
    category: offer.category,
    purchasePrice: amount,
    fees: 0,
    marketPrice: offer.marketPrice,
    condition: offer.condition,
    engineCondition: offer.engineCondition,
    bodyCondition: offer.bodyCondition,
    estimatedRepair: offer.estimatedRepair,
    repairRequired: true,
    source: 'staff-purchase',
    staffManaged: true,
    parkingSlot,
    businessStatus: 'in-transit',
    deliveredAt: routeArrivalAt,
    deliveryFallbackAt: routeArrivalAt + 120000,
    repairSpent: 0,
    purchasedAt: new Date(now).toISOString()
  };
  save.cash -= amount;
  save.ownedCars.push(car);
  recordStaffVehiclePurchase(save, car, now);
  const recent=Array.isArray(save.staffProcurementRecentModels)?save.staffProcurementRecentModels:[];
  save.staffProcurementRecentModels=[...recent.filter(id=>id!==offer.vehicleId),offer.vehicleId].slice(-5);
  grantStaffXp(save,'procurement',18);
  grantStaffXp(save, 'logistics', 8);
  applyCompanyExperience(save, 12);
  addStaffLog(save, 'purchase', 'Закупки приобрели ' + offer.model + ' за ' + amount + ' ₽. Машина едет на площадку.', amount, 0);
  return car;
}
function processStaffOperationsForUser(user) {
  const save = user.save || (user.save = initialSave());
  const staff = Array.isArray(save.staff) ? save.staff : [];
  if (!staff.length) return false;
  save.staffAutomation = save.staffAutomation || { procurement: true, service: true, sales: true, logistics: true, finance: true };
  save.staffAutomationNextAt = save.staffAutomationNextAt || {};
  save.staffLog = Array.isArray(save.staffLog) ? save.staffLog : [];
  save.ownedCars = Array.isArray(save.ownedCars) ? save.ownedCars : [];
  ensureStaffInbox(save);
  const now = Date.now();
  let changed = ensureStaffParkingSlots(save);
  changed = normalizeServiceAssignments(save, now) || changed;
  const teamCounts = Object.fromEntries(staffDepartmentIds.map(id => [id, staffTeam(save, id).length]));
  if (!save.staffAutoAssignedProcurement && staff.length) {
    save.staffAutoAssignedProcurement = true;
    if (!teamCounts.procurement) {
      const firstHire = [...staff].sort((a, b) => Number(b.skill || 1) - Number(a.skill || 1))[0];
      firstHire.department = 'procurement';
      teamCounts.procurement = 1;
      addStaffLog(save, 'info', firstHire.name + ' назначен в отдел закупок, чтобы компания начала самостоятельно приобретать автомобили.', 0, 0);
    }
    changed = true;
  }
  const enabled = id => save.staffAutomation[id] !== false && teamCounts[id] > 0;

  // A client-side route can stall behind the shared dealership driveway or a
  // collision. Never leave service work waiting forever for a browser callback:
  // after the normal route window, reconcile the car with its reserved lift.
  if (enabled('service')) {
    for (const car of save.ownedCars) {
      if (!car || car.staffManaged !== true) continue;
      if (car.businessStatus === 'to-service' || car.businessStatus === 'moving-to-lift') {
        const plannedArrival = Number(car.serviceArrivalAt) || 0;
        if (!plannedArrival || now < plannedArrival + 18000) continue;
        const liftCount = Math.max(1, Math.min(10, Number(save.serviceLiftCount) || 1));
        const lift = readServiceSlot(car.serviceBaySlot, liftCount);
        if (lift !== null) {
          car.businessStatus = 'in-service';
          car.serviceArrivalAt = 0;
          car.serviceFallbackAt = 0;
          delete car.serviceQueueSlot;
          delete car.serviceQueueOriginSlot;
          startServiceRepair(car, now);
          addStaffLog(save, 'service-arrival', car.model + ' автоматически принят на зарезервированный подъёмник №' + (lift + 1) + '. Начался 30-секундный ремонт.', 0, 0);
          changed = true;
        } else {
          const queue = readServiceSlot(car.serviceQueueSlot, 10);
          if (queue !== null) {
            car.businessStatus = 'service-queue';
            car.serviceQueueEnteredAt = Number(car.serviceQueueEnteredAt) || now;
            car.serviceArrivalAt = 0;
            car.serviceFallbackAt = 0;
            delete car.serviceStartedAt;
            car.serviceCompleteAt = 0;
            addStaffLog(save, 'service-queue', car.model + ' автоматически поставлен на отдельное место очереди №' + (queue + 1) + '. Ожидает свободный подъёмник.', 0, 0);
          } else {
            car.businessStatus = 'needs-repair';
            car.serviceArrivalAt = 0;
            car.serviceFallbackAt = 0;
            delete car.serviceBaySlot;
            delete car.serviceQueueSlot;
          }
          changed = true;
        }
      } else if (car.businessStatus === 'returning-to-showroom') {
        const plannedReturn = Number(car.returnAt) || 0;
        if (!plannedReturn || now < plannedReturn + 18000) continue;
        car.businessStatus = 'ready-for-sale';
        delete car.serviceBaySlot;
        delete car.serviceQueueSlot;
        delete car.serviceQueueOriginSlot;
        delete car.returnFromServiceBaySlot;
        car.returnAt = 0;
        car.returnFallbackAt = 0;
        car.readyAt = now;
        addStaffLog(save, 'return', car.model + ' освобождён с подъёмника и возвращён в автосалон. Маршрут восстановлен автоматически.', 0, 0);
        changed = true;
      }
    }
  }
  const procurementBudgetPct = Number.isFinite(Number(save.staffProcurementBudgetPct))
    ? Math.max(5, Math.min(100, Number(save.staffProcurementBudgetPct))) : 70;
  const targetMarginPct = Number.isFinite(Number(save.staffTargetMarginPct))
    ? Math.max(5, Math.min(150, Number(save.staffTargetMarginPct))) : 30;
  const cashBalance = Math.max(0, Number(save.cash) || 0);
  const procurementBudget = Math.max(0, Math.min(
    cashBalance * procurementBudgetPct / 100,
    cashBalance - Math.max(5000, cashBalance * .06)
  ));
  const capacity = Math.max(1, Math.min(100, Number(save.companyLevel) || 1));
  const activeAlreadyStored = () => !!save.activeInventoryId && save.ownedCars.some(car => car.id === save.activeInventoryId);
  const garageUsed = () => save.ownedCars.length + (save.carOwned && !save.carSold && !activeAlreadyStored() ? 1 : 0);
  const due = (department, delay) => {
    const next = Number(save.staffAutomationNextAt[department]) || 0;
    if (now < next) return false;
    save.staffAutomationNextAt[department] = now + delay;
    changed = true;
    return true;
  };

  // Procurement: deals above 30% projected margin are completed automatically.
  // Lower-margin opportunities are sent to the owner as an SMS for approval.
  if (enabled('procurement') && due('procurement', Math.max(35000, 85000 - teamCounts.procurement * 14000 - (staffTeam(save, 'procurement').some(e => e.isHead) ? 10000 : 0)))) {
    const pendingPurchase = save.staffInbox.some(thread => thread.kind === 'purchase' && thread.status === 'pending');
    if (!pendingPurchase && garageUsed() < capacity) {
      const team = staffTeam(save, 'procurement');
      const power = staffPower(team);
      const ownedModels=new Set(save.ownedCars.filter(car=>car.staffManaged&&car.vehicleId).map(car=>car.vehicleId));
      const candidates=staffVehicleStock.map(vehicle=>{
        const condition=Math.round(54+Math.min(20,power*2.2)+Math.random()*12);
        const engine=Math.max(42,Math.min(90,condition-3+Math.round((Math.random()-.5)*12)));
        const body=Math.max(42,Math.min(92,condition+Math.round((Math.random()-.5)*14)));
        const discount=Math.min(.13,.04+power*.012);
        const purchasePrice=roundMoney(vehicle.buy*(1-discount));
        const estimatedRepair=roundMoney((100-engine)*400+(100-body)*260);
        const expectedSalePrice=roundMoney(vehicle.market*.9);
        const totalCost=purchasePrice+estimatedRepair;
        const profitPotential=expectedSalePrice-totalCost;
        const marginPct=staffMarginPercent(expectedSalePrice,totalCost);
        return {vehicle,condition,engine,body,purchasePrice,estimatedRepair,expectedSalePrice,profitPotential,marginPct};
      }).filter(item=>item.profitPotential>0&&item.purchasePrice<=procurementBudget&&!ownedModels.has(item.vehicle.id))
        .sort((a,b)=>b.marginPct-a.marginPct||(b.profitPotential/b.purchasePrice)-(a.profitPotential/a.purchasePrice));
      const recentModels=new Set((save.staffProcurementRecentModels||[]).slice(-5));
      const freshCandidates=candidates.filter(item=>!recentModels.has(item.vehicle.id));
      const rotationPool=(freshCandidates.length?freshCandidates:candidates).slice(0,Math.min(4,freshCandidates.length||candidates.length));
      if(rotationPool.length){
        const chosen=rotationPool[Math.floor(Math.random()*rotationPool.length)];
        const vehicle = chosen.vehicle;
        const offer = {
          vehicleId: vehicle.id,
          model: vehicle.name,
          category: vehicle.category,
          purchasePrice: chosen.purchasePrice,
          sellerFloor: roundMoney(chosen.purchasePrice * .94),
          marketPrice: vehicle.market,
          expectedSalePrice: chosen.expectedSalePrice,
          estimatedRepair: chosen.estimatedRepair,
          condition: chosen.condition,
          engineCondition: chosen.engine,
          bodyCondition: chosen.body,
          marginPct: chosen.marginPct
        };
        if (chosen.marginPct < targetMarginPct) {
          const contactName = ['Алексей · поставщик', 'Денис · оптовик', 'Роман · выкуп'][Math.floor(Math.random() * 3)];
          const thread = createStaffSmsDeal(save, {
            kind: 'purchase',
            contactName: staffTeam(save, 'procurement')[0]?.name || 'Отдел закупок',
            subject: 'Нужно согласовать покупку',
            model: vehicle.name,
            amount: chosen.purchasePrice,
            marginPct: chosen.marginPct,
            offer,
            firstMessage: 'Нашёл ' + vehicle.name + '. Продавец просит ' + chosen.purchasePrice + ' ₽, ремонт ориентировочно ' + chosen.estimatedRepair + ' ₽. Ожидаемая цена перепродажи ' + chosen.expectedSalePrice + ' ₽, маржа около ' + chosen.marginPct.toFixed(1) + '%. Ниже установленной тобой минимальной маржи '+targetMarginPct.toFixed(1)+'%. Разрешишь сделку или поторгуемся?'
          });
          thread.counterparty = contactName;
          addStaffLog(save, 'info', 'Закупки отправили владельцу предложение по ' + vehicle.name + ': маржа ' + chosen.marginPct.toFixed(1) + '%. Ожидают решения.', chosen.purchasePrice, 0);
        } else {
          if (Number(save.cash || 0) >= chosen.purchasePrice) {
            completeStaffPurchase(save, offer, chosen.purchasePrice, now);
          }
        }
      } else if (garageUsed() >= capacity) {
        addStaffLog(save, 'info', 'Закупки приостановлены: в автопарке нет свободного места.', 0, 0);
      } else {
        addStaffLog(save, 'info', 'Закупки пока не нашли подходящую машину в доступном бюджете. Проверим рынок ещё раз позже.', 0, 0);
      }
    }
  }

  // Timed route completion used to teleport cars. Each route now changes
  // state only after the client physically reaches its destination.
  if(enabled('service')&&promoteServiceQueue(save,now))changed=true;

  // Assign a service lift if one is free; otherwise send the car to a
  // numbered physical waiting bay. A full queue leaves it at the dealership.
  if(enabled('service')&&due('service',Math.max(2500,17000-teamCounts.service*1450))){
    const target=save.ownedCars.find(car=>car.staffManaged&&car.businessStatus==='needs-repair');
    if(target){
      const freeLift=nextFreeServiceLift(save);
      const queueSlot=freeLift===null?nextServiceQueueSlot(save):null;
      if(freeLift!==null||queueSlot!==null){
        target.businessStatus='to-service';
        target.serviceSlot=Number(user.dealershipSlot)||1;
        if(freeLift!==null){target.serviceBaySlot=freeLift;delete target.serviceQueueSlot;}
        else{delete target.serviceBaySlot;target.serviceQueueSlot=queueSlot;}
        target.serviceArrivalAt=now+2500;
        target.serviceFallbackAt=target.serviceArrivalAt+480000;
        target.serviceCompleteAt=0;
        target.serviceWorkDuration=SERVICE_REPAIR_DURATION_MS;
        addStaffLog(save,'service-departure',target.model+(freeLift!==null
          ?' выехал к свободному подъёмнику №'+(freeLift+1)+'.'
          :' выехал в автосервис и занимает место №'+(queueSlot+1)+' в очереди.'),0,0);
        grantStaffXp(save,'service',8);
        changed=true;
      }
    }
  }

  // Repair every car whose reserved lift has completed its work.
  const servicePower=staffPower(staffTeam(save,'service'));
  const tools=Number(save.serviceToolLevel)||1;
  const lifts=Math.max(1,Math.min(10,Number(save.serviceLiftCount)||1));
  const financeDiscount=enabled('finance')?Math.min(.16,staffPower(staffTeam(save,'finance'))*.018):0;
  const repairTargets=enabled('service')
    ?save.ownedCars.filter(car=>car.staffManaged&&car.businessStatus==='in-service'&&Number(car.serviceCompleteAt)>0&&Number(car.serviceCompleteAt)<=now).slice(0,lifts)
    :[];
  for(const repairTarget of repairTargets){
    const toolDiscount=Math.min(.24,Math.max(0,tools-1)*.06);
    const teamDiscount=Math.min(.18,servicePower*.012);
    const repairCost=roundMoney((Number(repairTarget.estimatedRepair)||12000)*(1-Math.min(.58,toolDiscount+teamDiscount+financeDiscount)));
    if(Number(save.cash||0)>=repairCost){
      save.cash-=repairCost;
      repairTarget.repairSpent=repairCost;
      repairTarget.estimatedRepair=0;
      repairTarget.repairRequired=false;
      const quality=Math.min(99,92+tools+Math.floor(servicePower/2));
      repairTarget.condition=quality;
      repairTarget.engineCondition=Math.min(100,quality+2);
      repairTarget.bodyCondition=Math.max(90,quality-1);
      repairTarget.businessStatus='returning-to-showroom';
      repairTarget.returnFromServiceBaySlot=repairTarget.serviceBaySlot;
      repairTarget.serviceCompleteAt=0;
      delete repairTarget.serviceStartedAt;
      delete repairTarget.serviceWaitingForBudget;
      repairTarget.returnAt=staffRouteArrivalAt(save,now);
      repairTarget.returnFallbackAt=repairTarget.returnAt+480000;
      delete repairTarget.serviceQueueSlot;
      delete repairTarget.serviceQueueOriginSlot;
      repairTarget.repairedAt=new Date(now).toISOString();
      grantStaffXp(save,'service',24);
      grantStaffXp(save,'finance',10);
      applyCompanyExperience(save,10);
      addStaffLog(save,'repair','Механики завершили ремонт '+repairTarget.model+' за '+repairCost+' ₽. Машина возвращается в автосалон.',repairCost,0);
      changed=true;
    }else{
      repairTarget.serviceWaitingForBudget=true;
      repairTarget.serviceCompleteAt=now+60000;
      if(!repairTarget.repairBudgetWarningAt||now-Number(repairTarget.repairBudgetWarningAt)>300000){
        repairTarget.repairBudgetWarningAt=now;
        addStaffLog(save,'info','Автомобиль в сервисе ожидает бюджет на ремонт '+repairTarget.model+': нужно '+repairCost+' ₽.',0,0);
      }
      changed=true;
    }
  }
  if(enabled('service')&&promoteServiceQueue(save,now))changed=true;

  if (enabled('sales') && due('sales', Math.max(30000, 55000 - teamCounts.sales * 9000))) {
    const pendingSaleCars = new Set(save.staffInbox.filter(thread => thread.kind === 'sale' && thread.status === 'pending').map(thread => thread.offer?.carId));
    const target = save.ownedCars.find(car => car.staffManaged && car.businessStatus === 'ready-for-sale' && now >= (Number(car.staffNextSaleAt) || 0) && !pendingSaleCars.has(car.id));
    if (target) {
      const power = staffPower(staffTeam(save, 'sales'));
      const offerFactor = Math.min(.98, .88 + power * .015 + (enabled('finance') ? .015 : 0));
      const salePrice = roundMoney(Number(target.marketPrice) * offerFactor);
      const totalCost = Number(target.purchasePrice || 0) + Number(target.repairSpent || 0);
      const profit = salePrice - totalCost;
      const marginPct = staffMarginPercent(salePrice, totalCost);
      if (profit <= 0) {
        const buyerMaxPrice = roundMoney(Number(target.marketPrice) * Math.min(.995, offerFactor + .06));
        const contactName = ['Илья · покупатель', 'Максим · клиент', 'Андрей · покупатель'][Math.floor(Math.random() * 3)];
        const thread = createStaffSmsDeal(save, {
          kind: 'sale',
          contactName: staffTeam(save, 'sales')[0]?.name || 'Отдел продаж',
          subject: 'Покупатель торгуется',
          model: target.model,
          amount: salePrice,
          marginPct,
          offer: {
            carId: target.id,
            salePrice,
            totalCost,
            profit,
            buyerMaxPrice,
            marketPrice: Number(target.marketPrice) || 0,
            marginPct
          },
          firstMessage: 'Есть покупатель на ' + target.model + '. Он предлагает ' + salePrice + ' ₽ при себестоимости ' + totalCost + ' ₽. Прибыль будет ' + profit + ' ₽, маржа ' + marginPct.toFixed(1) + '%. Покупатель может подняться максимум до ' + buyerMaxPrice + ' ₽. Нужна твоя команда: принимать или торговаться?'
        });
        thread.counterparty = contactName;
        target.staffNextSaleAt = now + 120000;
        addStaffLog(save, 'info', 'Продажи запросили согласование предложения по ' + target.model + ': маржа ' + marginPct.toFixed(1) + '%.', salePrice, profit);
      } else {
        completeStaffSale(save, target, salePrice, now);
      }
      changed = true;
    }
  }

  if (changed) {
    user.staffRevision = (Number(user.staffRevision) || 0) + 1;
  }
  return changed;
}

function newAuctionLot() {
  const vehicle = auctionStock[Math.floor(Math.random() * auctionStock.length)];
  const condition = Math.round(24 + Math.random() * 69);
  const engineCondition = Math.max(8, Math.min(98, condition + Math.round((Math.random() - .5) * 35)));
  const bodyCondition = Math.max(8, Math.min(99, condition + Math.round((Math.random() - .5) * 28)));
  const repairCost = roundMoney((100 - engineCondition) * 3200 + (100 - bodyCondition) * 1800);
  const fees = roundMoney(vehicle.market * .025 + 12000);
  const openingPrice = roundMoney(vehicle.market * (.16 + Math.random() * .14));
  const botCeiling = roundMoney(Math.max(openingPrice + 10000, vehicle.market * (.66 + Math.random() * .08) - repairCost - fees));
  return {
    id: randomUUID(),
    vehicleId: vehicle.id,
    name: vehicle.name,
    category: vehicle.category,
    marketPrice: vehicle.market,
    condition,
    engineCondition,
    bodyCondition,
    repairCost,
    fees,
    openingPrice,
    currentBid: openingPrice,
    leader: 'auction-house',
    leaderName: 'Аукционный дом',
    botCeiling,
    botName: ['АвтоТрейд', 'Север Моторс', 'Гараж 24', 'Профи Выкуп'][Math.floor(Math.random() * 4)],
    endsAt: Date.now() + 120000,
    createdAt: Date.now(),
    status: 'open'
  };
}

function currentAuction() {
  const lot = store.auction;
  const hasPlayerLeader = lot && store.users.some(user => user.id === lot.leader);
  const auctionFinishedWithoutPlayer = lot && lot.status === 'open' && lot.endsAt <= Date.now() && !hasPlayerLeader;
  if (!lot || lot.status === 'sold' || auctionFinishedWithoutPlayer) {
    store.auction = newAuctionLot();
    persist();
  }
  return store.auction;
}

function publicAuction(lot) {
  if (!lot) return null;
  const { botCeiling, ...safe } = lot;
  return { ...safe, minNextBid: lot.currentBid + Math.max(5000, Math.round(lot.currentBid * .025)) };
}


const scrapyardStock = [
  { id: 'golf-v', name: 'Volkswagen Golf V', category: 'Эконом', market: 480000 },
  { id: 'focus-3', name: 'Ford Focus III', category: 'Эконом', market: 620000 },
  { id: 'octavia-a5', name: 'Skoda Octavia A5 Combi', category: 'Эконом', market: 980000 },
  { id: 'passat-b7', name: 'Volkswagen Passat B7', category: 'Бизнес', market: 1450000 },
  { id: 'bmw-e60', name: 'BMW 525i E60', category: 'Бизнес', market: 1250000 },
  { id: 'mercedes-w212', name: 'Mercedes-Benz E-Class W212', category: 'Бизнес', market: 1950000 },
  { id: 'audi-a6', name: 'Audi A6 C7', category: 'Бизнес', market: 2150000 },
  { id: 'volkswagen-beetle', name: 'Volkswagen Beetle', category: 'Эконом', market: 88000 },
  { id: 'subaru-wrx-sti', name: 'Subaru Impreza WRX STI', category: 'Бизнес', market: 930000 },
  { id: 'chevrolet-caprice', name: 'Chevrolet Caprice Classic', category: 'Бизнес', market: 345000 },
  { id: 'delorean-dmc-12', name: 'DeLorean DMC-12', category: 'Премиум', market: 4600000 },
  { id: 'citroen-2cv', name: 'Citroën 2CV', category: 'Эконом', market: 105000 },
  { id: 'jaguar-e-type', name: 'Jaguar E-Type', category: 'Премиум', market: 3900000 },
  { id: 'mclaren-p1', name: 'McLaren P1', category: 'Гиперкар', market: 83000000 },
  { id: 'classic-mini', name: 'Classic Mini', category: 'Эконом', market: 120000 }
];

function newScrapyardLot() {
  const vehicle = scrapyardStock[Math.floor(Math.random() * scrapyardStock.length)];
  const condition = Math.round(8 + Math.random() * 20);
  const engineCondition = Math.round(3 + Math.random() * 23);
  const bodyCondition = Math.round(5 + Math.random() * 28);
  const repairCost = roundMoney(vehicle.market * (0.12 + (100 - condition) / 100 * 0.18));
  return {
    id: randomUUID(),
    vehicleId: vehicle.id,
    name: vehicle.name,
    category: vehicle.category,
    marketPrice: vehicle.market,
    condition,
    engineCondition,
    bodyCondition,
    repairCost,
    openingPrice: roundMoney(vehicle.market * 0.5),
    bids: {},
    status: 'open',
    createdAt: Date.now(),
    endsAt: Date.now() + 60000,
    nextArrivalAt: 0,
    leaderId: null,
    leaderName: 'Пока нет ставок',
    currentBid: 0,
    winnerId: null,
    winnerName: null,
    winningBid: 0
  };
}

function settleScrapyardLot(lot) {
  const bids = Object.values(lot.bids || {}).sort((a, b) =>
    b.amount - a.amount || a.placedAt - b.placedAt
  );
  for (const bid of bids) {
    const user = store.users.find(item => item.id === bid.userId);
    if (!user) continue;
    user.save = user.save || initialSave();
    user.save.ownedCars = Array.isArray(user.save.ownedCars) ? user.save.ownedCars : [];
    const garageCapacity = Math.max(1, Math.min(100, Number(user.save.companyLevel) || 1));
    if (user.save.ownedCars.length >= garageCapacity) continue;
    if (Number(user.save.cash || 0) < bid.amount) continue;

    user.save.cash -= bid.amount;
    user.save.ownedCars.push({
      id: lot.vehicleId + '-scrap-' + lot.id.slice(0, 8),
      scrapyardLotId: lot.id,
      vehicleId: lot.vehicleId,
      model: lot.name,
      category: lot.category,
      purchasePrice: bid.amount,
      fees: 0,
      marketPrice: lot.marketPrice,
      condition: lot.condition,
      engineCondition: lot.engineCondition,
      bodyCondition: lot.bodyCondition,
      estimatedRepair: lot.repairCost,
      repairRequired: true,
      source: 'scrapyard',
      purchasedAt: new Date().toISOString()
    });
    user.save.companyXp = Math.max(0, Number(user.save.companyXp) || 0) + 35;
    user.scrapyardRevision = (Number(user.scrapyardRevision) || 0) + 1;
    lot.status = 'sold';
    lot.winnerId = user.id;
    lot.winnerName = user.companyName || user.displayName;
    lot.winningBid = bid.amount;
    lot.leaderId = user.id;
    lot.leaderName = user.companyName || user.displayName;
    lot.currentBid = bid.amount;
    lot.nextArrivalAt = Date.now() + 10000;
    persist();
    return;
  }
  lot.status = bids.length ? 'unsold' : 'unsold';
  lot.winnerId = null;
  lot.winnerName = null;
  lot.nextArrivalAt = Date.now() + 10000;
  persist();
}

function currentScrapyardLot() {
  if (!store.scrapyard) {
    store.scrapyard = newScrapyardLot();
    persist();
  }
  let lot = store.scrapyard;
  if (lot.status === 'open' && lot.endsAt <= Date.now()) {
    settleScrapyardLot(lot);
  }
  if (lot.status !== 'open' && lot.nextArrivalAt <= Date.now()) {
    store.scrapyard = newScrapyardLot();
    persist();
    lot = store.scrapyard;
  }
  return lot;
}

function publicScrapyardLot(lot, user) {
  const bids = Object.values(lot.bids || {}).sort((a, b) => b.amount - a.amount || a.placedAt - b.placedAt);
  const leading = bids[0] || null;
  return {
    id: lot.id,
    vehicleId: lot.vehicleId,
    name: lot.name,
    category: lot.category,
    marketPrice: lot.marketPrice,
    condition: lot.condition,
    engineCondition: lot.engineCondition,
    bodyCondition: lot.bodyCondition,
    repairCost: lot.repairCost,
    openingPrice: lot.openingPrice,
    currentBid: leading?.amount || 0,
    leaderId: leading?.userId || null,
    leaderName: leading?.companyName || 'Пока нет ставок',
    bidsCount: bids.length,
    bids: bids.map(item => ({ userId: item.userId, companyName: item.companyName, amount: item.amount, placedAt: item.placedAt })),
    ownBid: lot.bids?.[user.id]?.amount || 0,
    minNextBid: leading
      ? (leading.userId === user.id ? leading.amount + 1000 : leading.amount + Math.max(5000, Math.round(leading.amount * 0.025)))
      : lot.openingPrice,
    status: lot.status,
    createdAt: lot.createdAt,
    endsAt: lot.endsAt,
    nextArrivalAt: lot.nextArrivalAt,
    winnerId: lot.winnerId,
    winnerName: lot.winnerName,
    winningBid: lot.winningBid
  };
}

async function handleHttp(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'GET' && url.pathname === '/health') {
    return sendJson(res, 200, {
      ok: true,
      players: online.size,
      capacity: MAX_PLAYERS,
      accounts: store.users.length,
      accountCapacity: MAX_ACCOUNTS
    });
  }

  if (req.method === 'POST' && url.pathname === '/auth/register') {
    let body;
    try { body = await readJson(req); } catch { return sendJson(res, 400, { error: 'Некорректные данные запроса.' }); }
    const username = cleanText(body.username, 20).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    const displayName = cleanText(body.displayName, 28, username);
    const companyName = cleanText(body.companyName, 36, 'Автосалон ' + (store.users.length + 1));
    if (!/^[a-z0-9._-]{3,20}$/.test(username)) return sendJson(res, 400, { error: 'Логин: от 3 до 20 символов, латиница, цифры, точка, дефис или подчёркивание.' });
    if (password.length < 8 || password.length > 128) return sendJson(res, 400, { error: 'Пароль должен содержать от 8 до 128 символов.' });
    if (displayName.length < 2 || companyName.length < 2) return sendJson(res, 400, { error: 'Укажи имя игрока и название автосалона.' });
    if (store.users.some(user => user.username === username)) return sendJson(res, 409, { error: 'Этот логин уже занят.' });
    if (store.users.length >= MAX_ACCOUNTS) return sendJson(res, 409, { error: 'Все четыре автосалона уже заняты. Сейчас сессия рассчитана на четырёх владельцев.' });

    const taken = new Set(store.users.map(user => user.dealershipSlot));
    const dealershipSlot = [1, 2, 3, 4].find(slot => !taken.has(slot));
    const salt = randomBytes(16).toString('hex');
    const passwordHash = scryptSync(password, salt, 64).toString('hex');
    const user = {
      id: randomUUID(),
      username,
      displayName,
      companyName,
      dealershipSlot,
      passwordSalt: salt,
      passwordHash,
      createdAt: new Date().toISOString(),
      save: initialSave()
    };
    store.users.push(user);
    const token = issueSession(user);
    return sendJson(res, 201, { token, user: safeUser(user), capacity: MAX_PLAYERS });
  }

  if (req.method === 'POST' && url.pathname === '/auth/login') {
    let body;
    try { body = await readJson(req); } catch { return sendJson(res, 400, { error: 'Некорректные данные запроса.' }); }
    const username = cleanText(body.username, 20).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    const user = store.users.find(item => item.username === username);
    if (!user || password.length > 128) return sendJson(res, 401, { error: 'Неверный логин или пароль.' });
    const candidate = scryptSync(password, user.passwordSalt, 64);
    const actual = Buffer.from(user.passwordHash, 'hex');
    if (actual.length !== candidate.length || !timingSafeEqual(actual, candidate)) {
      return sendJson(res, 401, { error: 'Неверный логин или пароль.' });
    }
    const token = issueSession(user);
    return sendJson(res, 200, { token, user: safeUser(user), capacity: MAX_PLAYERS });
  }

  if (req.method === 'GET' && url.pathname === '/auth/me') {
    const user = authUser(req);
    return user ? sendJson(res, 200, { user: safeUser(user), capacity: MAX_PLAYERS })
      : sendJson(res, 401, { error: 'Сессия истекла. Войди снова.' });
  }

  if (req.method === 'POST' && url.pathname === '/auth/logout') {
    const user = authUser(req);
    if (user) {
      const header = req.headers.authorization || '';
      const tokenHash = createHash('sha256').update(header.slice(7)).digest('hex');
      store.sessions = store.sessions.filter(item => item.tokenHash !== tokenHash);
      persist();
    }
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/state') {
    const user = authUser(req);
    if (!user) return sendJson(res, 401, { error: 'Требуется вход в аккаунт.' });
    let body;
    try { body = await readJson(req); } catch { return sendJson(res, 400, { error: 'Некорректное сохранение.' }); }
    const previousSave = user.save || initialSave();
    const nextSave = normalizeSave(body.save, previousSave);
    const clientScrapyardRevision = Math.max(0, Number(body.save?.scrapyardRevision) || 0);
    const serverScrapyardRevision = Math.max(0, Number(user.scrapyardRevision) || 0);
    const clientStaffRevision = Math.max(0, Number(body.save?.staffRevision) || 0);
    const serverStaffRevision = Math.max(0, Number(user.staffRevision) || 0);
    if (clientScrapyardRevision < serverScrapyardRevision) {
      nextSave.cash = previousSave.cash;
      nextSave.ownedCars = previousSave.ownedCars;
      nextSave.companyXp = previousSave.companyXp;
      nextSave.companyLevel = previousSave.companyLevel;
      nextSave.dealershipLevel = previousSave.dealershipLevel;
    }
    if (clientStaffRevision < serverStaffRevision) {
      // Background staff jobs are server-owned; an older tab must not undo their purchases, repairs or sales.
      for (const key of ['cash', 'ownedCars', 'totalProfit', 'sales', 'companyXp', 'companyLevel', 'dealershipLevel', 'staff', 'staffLog', 'staffInbox', 'staffAutomation', 'staffAutomationNextAt', 'staffAutoAssignedProcurement', 'staffProcurementBudgetPct', 'staffTargetMarginPct', 'staffProcurementRecentModels', 'serviceEmployeeSlots', 'serviceToolLevel', 'serviceLiftCount']) {
        nextSave[key] = previousSave[key];
      }
    }
    user.save = nextSave;
    persist();
    return sendJson(res, 200, { ok: true, savedAt: new Date().toISOString(), scrapyardRevision: serverScrapyardRevision, staffRevision: serverStaffRevision });
  }

  if (req.method === 'GET' && url.pathname === '/staff/status') {
    const user = authUser(req);
    if (!user) return sendJson(res, 401, { error: 'Требуется вход в аккаунт.' });
    user.save = user.save || initialSave();
    const historyChanged = ensureStaffVehicleHistory(user.save);
    if (processStaffOperationsForUser(user) || historyChanged) persist();
    return sendJson(res, 200, { save: user.save || initialSave(), revision: Number(user.staffRevision) || 0 });
  }

  if (req.method === 'GET' && url.pathname === '/staff/history') {
    const user = authUser(req);
    if (!user) return sendJson(res, 401, { error: 'Требуется вход в аккаунт.' });
    user.save = user.save || initialSave();
    const changed = ensureStaffVehicleHistory(user.save);
    if (changed) persist();
    const history = user.save.staffVehicleHistory || [];
    const sold = history.filter(item => item.soldAt);
    const active = history.filter(item => !item.soldAt);
    const knownProfits = sold.filter(item => Number.isFinite(Number(item.profit)));
    return sendJson(res, 200, {
      history,
      stats: {
        bought: history.length,
        sold: sold.length,
        active: active.length,
        profit: knownProfits.reduce((sum, item) => sum + Number(item.profit || 0), 0)
      }
    });
  }

  if (req.method === 'POST' && url.pathname === '/staff/hire') {
    const user = authUser(req);
    if (!user) return sendJson(res, 401, { error: 'Требуется вход в аккаунт.' });
    let body;
    try { body = await readJson(req); }
    catch { return sendJson(res, 400, { error: 'Некорректные данные кандидата.' }); }

    // Bring server-owned operations current before checking balances and staff capacity.
    if (processStaffOperationsForUser(user)) persist();
    const save = user.save || (user.save = initialSave());
    save.staff = Array.isArray(save.staff) ? save.staff : [];
    const department = cleanText(body.department, 24);
    if (!staffDepartmentIds.includes(department)) {
      return sendJson(res, 400, { error: 'Выбери корректный отдел компании.' });
    }
    if ((Number(save.companyLevel) || 1) < 3) {
      return sendJson(res, 403, { error: 'Найм персонала открывается с 3-го уровня компании.' });
    }

    const serviceSlots = Math.max(4, Math.min(10, Number(save.serviceEmployeeSlots) || 4));
    const totalCapacity = 16 + serviceSlots;
    const departmentCapacity = department === 'service' ? serviceSlots : 4;
    if (save.staff.length >= totalCapacity) {
      return sendJson(res, 409, { error: 'Штат компании заполнен (' + totalCapacity + ' человек).' });
    }
    const departmentCount = save.staff.filter(employee => employee.department === department).length;
    if (departmentCount >= departmentCapacity) {
      return sendJson(res, 409, { error: 'В отделе «' + department + '» достигнут лимит ' + departmentCapacity + ' сотрудников.' });
    }

    const name = cleanText(body.name, 64);
    const trait = cleanText(body.trait, 80, 'Универсальный специалист');
    const skill = Number(body.skill);
    const cost = Number(body.cost);
    if (!name || name.length < 3 || !Number.isInteger(skill) || skill < 1 || skill > 3 ||
        ![8000, 10500, 13000, 15500, 18000].includes(cost)) {
      return sendJson(res, 400, { error: 'Данные кандидата устарели. Обнови список кандидатов.' });
    }
    if ((Number(save.cash) || 0) < cost) {
      return sendJson(res, 400, { error: 'Не хватает денег на найм.' });
    }

    const employee = {
      id: randomUUID(),
      name,
      department,
      xp: 0,
      skill,
      isHead: false,
      trait
    };
    save.cash = (Number(save.cash) || 0) - cost;
    save.staff.push(employee);
    addStaffLog(save, 'hire', employee.name + ' принят в отдел «' + department + '».', cost, 0);
    user.staffRevision = (Number(user.staffRevision) || 0) + 1;
    persist();
    return sendJson(res, 200, {
      ok: true,
      employee,
      save,
      revision: user.staffRevision
    });
  }

  if (req.method === 'POST' && url.pathname === '/staff/department') {
    const user = authUser(req);
    if (!user) return sendJson(res, 401, { error: 'Требуется вход в аккаунт.' });
    let body;
    try { body = await readJson(req); } catch { return sendJson(res, 400, { error: 'Некорректный перевод сотрудника.' }); }
    const save = user.save || (user.save = initialSave());
    save.staff = Array.isArray(save.staff) ? save.staff : [];
    const employee = save.staff.find(item => item.id === cleanText(body.employeeId, 96));
    const department = cleanText(body.department, 24);
    if (!employee) return sendJson(res, 404, { error: 'Сотрудник уже отсутствует в штате.' });
    if (!staffDepartmentIds.includes(department)) return sendJson(res, 400, { error: 'Выбран неизвестный отдел.' });
    const capacity = department === 'service'
      ? Math.max(4, Math.min(10, Number(save.serviceEmployeeSlots) || 4)) : 4;
    const count = save.staff.filter(item => item.department === department && item.id !== employee.id).length;
    if (count >= capacity) return sendJson(res, 409, { error: 'В отделе достигнут лимит ' + capacity + ' сотрудников.' });
    if (employee.department !== department) {
      employee.department = department;
      employee.isHead = false;
      addStaffLog(save, 'info', employee.name + ' переведён в отдел «' + department + '».', 0, 0);
      user.staffRevision = (Number(user.staffRevision) || 0) + 1;
      persist();
    }
    return sendJson(res, 200, { ok: true, save, revision: Number(user.staffRevision) || 0 });
  }

  if (req.method === 'POST' && url.pathname === '/staff/train') {
    const user = authUser(req);
    if (!user) return sendJson(res, 401, { error: 'Требуется вход в аккаунт.' });
    let body;
    try { body = await readJson(req); } catch { return sendJson(res, 400, { error: 'Некорректное обучение.' }); }
    const save = user.save || (user.save = initialSave());
    const employee = (Array.isArray(save.staff) ? save.staff : []).find(item => item.id === cleanText(body.employeeId, 96));
    if (!employee) return sendJson(res, 404, { error: 'Сотрудник уже отсутствует в штате.' });
    const level = staffExperienceLevel(employee.xp);
    const cost = 7000 + level * 3500;
    if (level >= 6) return sendJson(res, 409, { error: 'У сотрудника максимальный уровень.' });
    if ((Number(save.cash) || 0) < cost) return sendJson(res, 400, { error: 'Не хватает денег на обучение.' });
    save.cash -= cost;
    employee.xp = Math.min(100000, (Number(employee.xp) || 0) + 90);
    addStaffLog(save, 'info', employee.name + ' прошёл обучение. Новый уровень: ' + staffExperienceLevel(employee.xp) + '.', cost, 0);
    user.staffRevision = (Number(user.staffRevision) || 0) + 1;
    persist();
    return sendJson(res, 200, { ok: true, save, revision: user.staffRevision, cost });
  }

  if (req.method === 'POST' && url.pathname === '/staff/leader') {
    const user = authUser(req);
    if (!user) return sendJson(res, 401, { error: 'Требуется вход в аккаунт.' });
    let body;
    try { body = await readJson(req); } catch { return sendJson(res, 400, { error: 'Некорректное назначение руководителя.' }); }
    const save = user.save || (user.save = initialSave());
    const employee = (Array.isArray(save.staff) ? save.staff : []).find(item => item.id === cleanText(body.employeeId, 96));
    if (!employee) return sendJson(res, 404, { error: 'Сотрудник уже отсутствует в штате.' });
    if (employee.isHead) {
      employee.isHead = false;
      addStaffLog(save, 'info', employee.name + ' снят с должности руководителя.', 0, 0);
    } else {
      if ((Number(save.companyLevel) || 1) < 4 || staffExperienceLevel(employee.xp) < 3) {
        return sendJson(res, 403, { error: 'Нужен 4-й уровень компании и 3-й уровень специалиста.' });
      }
      for (const colleague of save.staff) if (colleague.department === employee.department) colleague.isHead = false;
      employee.isHead = true;
      addStaffLog(save, 'info', employee.name + ' назначен руководителем отдела «' + employee.department + '».', 0, 0);
    }
    user.staffRevision = (Number(user.staffRevision) || 0) + 1;
    persist();
    return sendJson(res, 200, { ok: true, save, revision: user.staffRevision });
  }

  if (req.method === 'POST' && url.pathname === '/staff/automation') {
    const user = authUser(req);
    if (!user) return sendJson(res, 401, { error: 'Требуется вход в аккаунт.' });
    let body;
    try { body = await readJson(req); } catch { return sendJson(res, 400, { error: 'Некорректные настройки персонала.' }); }
    user.save = user.save || initialSave();
    const automation = body.automation && typeof body.automation === 'object' ? body.automation : {};
    user.save.staffAutomation = Object.fromEntries(staffDepartmentIds.map(id => [id, automation[id] !== false]));
    user.save.staffAutomationNextAt = user.save.staffAutomationNextAt || {};
    for (const id of staffDepartmentIds) if (user.save.staffAutomation[id]) user.save.staffAutomationNextAt[id] = 0;
    user.staffRevision = (Number(user.staffRevision) || 0) + 1;
    persist();
    return sendJson(res, 200, { ok: true, automation: user.save.staffAutomation, revision: user.staffRevision });
  }

  if (req.method === 'POST' && url.pathname === '/staff/policy') {
    const user = authUser(req);
    if (!user) return sendJson(res, 401, { error: 'Требуется вход в аккаунт.' });
    let body;
    try { body = await readJson(req); } catch { return sendJson(res, 400, { error: 'Некорректные правила закупок.' }); }
    const budgetPct = Number(body.staffProcurementBudgetPct);
    const marginPct = Number(body.staffTargetMarginPct);
    if (!Number.isFinite(budgetPct) || !Number.isFinite(marginPct)) {
      return sendJson(res, 400, { error: 'Укажи числовой лимит закупок и минимальную маржу.' });
    }
    user.save = user.save || initialSave();
    user.save.staffProcurementBudgetPct = Math.round(Math.max(5, Math.min(100, budgetPct)) * 10) / 10;
    user.save.staffTargetMarginPct = Math.round(Math.max(5, Math.min(150, marginPct)) * 10) / 10;
    user.staffRevision = (Number(user.staffRevision) || 0) + 1;
    persist();
    return sendJson(res, 200, {
      ok: true,
      policy: {
        staffProcurementBudgetPct: user.save.staffProcurementBudgetPct,
        staffTargetMarginPct: user.save.staffTargetMarginPct
      },
      revision: user.staffRevision
    });
  }

  if (req.method === 'POST' && url.pathname === '/staff/service-upgrade') {
    const user=authUser(req);
    if(!user)return sendJson(res,401,{error:'Требуется вход в аккаунт.'});
    let body;
    try{body=await readJson(req);}catch{return sendJson(res,400,{error:'Некорректное улучшение автосервиса.'});}
    user.save=user.save||initialSave();
    const save=user.save,type=cleanText(body.type,24);
    const upgrades={
      staff:{key:'serviceEmployeeSlots',start:4,max:10,step:2,baseCost:85000,title:'Места для механиков'},
      tools:{key:'serviceToolLevel',start:1,max:5,step:1,baseCost:65000,title:'Профессиональный инструмент'},
      lifts:{key:'serviceLiftCount',start:1,max:10,step:1,baseCost:125000,title:'Автоподъёмники'}
    };
    const upgrade=upgrades[type];
    if(!upgrade)return sendJson(res,400,{error:'Неизвестный тип улучшения.'});
    const current=Number(save[upgrade.key])||upgrade.start;
    if(current>=upgrade.max)return sendJson(res,409,{error:'Достигнут максимальный уровень.'});
    const cost=roundMoney(upgrade.baseCost*(1+(current-upgrade.start)/upgrade.step));
    if(Number(save.cash||0)<cost)return sendJson(res,400,{error:'Не хватает денег. Нужно '+cost+' ₽.'});
    save.cash-=cost;
    save[upgrade.key]=Math.min(upgrade.max,current+upgrade.step);
    addStaffLog(save,'service-upgrade',upgrade.title+': теперь '+save[upgrade.key]+'. Потрачено '+cost+' ₽.',cost,0);
    user.staffRevision=(Number(user.staffRevision)||0)+1;
    persist();
    return sendJson(res,200,{ok:true,cost,cash:save.cash,
      service:{serviceEmployeeSlots:save.serviceEmployeeSlots||4,serviceToolLevel:save.serviceToolLevel||1,serviceLiftCount:save.serviceLiftCount||1},
      save,revision:user.staffRevision});
  }

  if (req.method === 'POST' && url.pathname === '/staff/vehicle-arrived') {
    const user = authUser(req);
    if (!user) return sendJson(res, 401, { error: 'Требуется вход в аккаунт.' });
    let body;
    try { body = await readJson(req); } catch { return sendJson(res, 400, { error: 'Некорректное подтверждение маршрута.' }); }
    const carId = cleanText(body.carId, 96);
    const expectedStatus = cleanText(body.expectedStatus, 40);
    if (!carId || !['in-transit', 'to-service', 'moving-to-lift', 'returning-to-showroom'].includes(expectedStatus)) {
      return sendJson(res, 400, { error: 'Не удалось определить автомобиль или этап маршрута.' });
    }
    user.save = user.save || initialSave();
    const car = (Array.isArray(user.save.ownedCars) ? user.save.ownedCars : []).find(item =>
      item.id === carId && item.staffManaged === true
    );
    if (!car) return sendJson(res, 404, { error: 'Автомобиль компании не найден.' });
    if (car.businessStatus !== expectedStatus) {
      return sendJson(res, 409, { error: 'Этап маршрута уже изменился.', businessStatus: car.businessStatus });
    }
    const now = Date.now();
    if (expectedStatus === 'in-transit') {
      car.businessStatus = 'needs-repair';
      car.deliveredAt = 0;
      car.deliveryFallbackAt = 0;
      addStaffLog(user.save, 'delivery', 'Логистика физически доставила ' + car.model + ' на площадку автосалона. Автомобиль ожидает механиков.', 0, 0);
    } else if (expectedStatus === 'to-service') {
      car.serviceArrivalAt=0;
      car.serviceFallbackAt=0;
      const liftCount=Math.max(1,Math.min(10,Number(user.save.serviceLiftCount)||1));
      let lift=readServiceSlot(car.serviceBaySlot,liftCount);
      const liftTaken=lift!==null&&user.save.ownedCars.some(other=>other!==car&&other.staffManaged&&
        ['to-service','moving-to-lift','in-service'].includes(other.businessStatus)&&
        readServiceSlot(other.serviceBaySlot,liftCount)===lift);
      if(lift!==null&&!liftTaken){
        car.serviceBaySlot=lift;
        delete car.serviceQueueSlot;
        delete car.serviceQueueOriginSlot;
        car.businessStatus='in-service';
        startServiceRepair(car,now);
        addStaffLog(user.save,'service-arrival',car.model+' заехал на подъёмник №'+(lift+1)+'. Начался 30-секундный ремонт.',0,0);
      }else{
        delete car.serviceBaySlot;
        let queue=readServiceSlot(car.serviceQueueSlot,10);
        const queueTaken=queue!==null&&user.save.ownedCars.some(other=>other!==car&&other.staffManaged&&
          ['to-service','service-queue'].includes(other.businessStatus)&&
          readServiceSlot(other.serviceQueueSlot,10)===queue);
        if(queue===null||queueTaken)queue=nextServiceQueueSlot(user.save);
        if(queue===null){
          delete car.serviceQueueSlot;
          car.businessStatus='needs-repair';
        }else{
          car.serviceQueueSlot=queue;
          car.businessStatus='service-queue';
          car.serviceQueueEnteredAt=now;
        }
        car.serviceCompleteAt=0;
        delete car.serviceStartedAt;
        car.serviceWaitingForBudget=false;
        addStaffLog(user.save,'service-queue',car.model+' прибыл в автосервис и ожидает отдельное свободное место в очереди.',0,0);
      }
      car.serviceArrivalAt=0;
      car.serviceFallbackAt=0;
    } else if(expectedStatus==='moving-to-lift'){
      const liftCount=Math.max(1,Math.min(10,Number(user.save.serviceLiftCount)||1));
      const lift=readServiceSlot(car.serviceBaySlot,liftCount);
      const liftTaken=lift===null||user.save.ownedCars.some(other=>other!==car&&other.staffManaged&&
        ['to-service','moving-to-lift','in-service'].includes(other.businessStatus)&&
        readServiceSlot(other.serviceBaySlot,liftCount)===lift);
      if(liftTaken){
        delete car.serviceBaySlot;
        delete car.serviceQueueOriginSlot;
        const queue=nextServiceQueueSlot(user.save);
        if(queue===null){
          delete car.serviceQueueSlot;
          car.businessStatus='needs-repair';
        }else{
          car.serviceQueueSlot=queue;
          car.businessStatus='service-queue';
          car.serviceQueueEnteredAt=now;
        }
        car.serviceCompleteAt=0;
        delete car.serviceStartedAt;
        car.serviceWaitingForBudget=false;
      }else{
        car.serviceBaySlot=lift;
        delete car.serviceQueueSlot;
        delete car.serviceQueueOriginSlot;
        car.businessStatus='in-service';
        car.serviceArrivalAt=0;
        car.serviceFallbackAt=0;
        startServiceRepair(car,now);
        addStaffLog(user.save,'service-arrival',car.model+' заехал на подъёмник №'+(lift+1)+'. Начался 30-секундный ремонт.',0,0);
      }
    } else {
      car.businessStatus = 'ready-for-sale';
      delete car.serviceBaySlot;
      delete car.serviceQueueSlot;
      delete car.serviceQueueOriginSlot;
      delete car.returnFromServiceBaySlot;
      car.returnAt = 0;
      car.returnFallbackAt = 0;
      car.readyAt = now;
      addStaffLog(user.save, 'return', car.model + ' вернулся из автосервиса и выставлен на площадку для продажи.', 0, 0);
    }
    user.staffRevision = (Number(user.staffRevision) || 0) + 1;
    persist();
    return sendJson(res, 200, {
      ok: true,
      businessStatus: car.businessStatus,
      revision: user.staffRevision,
      save: user.save
    });
  }

  if (req.method === 'POST' && url.pathname === '/staff/dismiss') {
    const user = authUser(req);
    if (!user) return sendJson(res, 401, { error: 'Требуется вход в аккаунт.' });
    let body;
    try { body = await readJson(req); } catch { return sendJson(res, 400, { error: 'Некорректный запрос на увольнение.' }); }
    user.save = user.save || initialSave();
    const employeeId = cleanText(body.employeeId, 96);
    const index = Array.isArray(user.save.staff) ? user.save.staff.findIndex(item => item.id === employeeId) : -1;
    if (index < 0) return sendJson(res, 404, { error: 'Сотрудник уже отсутствует в штате.' });
    const [employee] = user.save.staff.splice(index, 1);
    addStaffLog(user.save, 'info', employee.name + ' уволен из компании. Освободилось место в штате.', 0, 0);
    user.staffRevision = (Number(user.staffRevision) || 0) + 1;
    persist();
    return sendJson(res, 200, { ok: true, save: user.save, revision: user.staffRevision });
  }

  if (req.method === 'POST' && url.pathname === '/staff/deal/respond') {
    const user = authUser(req);
    if (!user) return sendJson(res, 401, { error: 'Требуется вход в аккаунт.' });
    let body;
    try { body = await readJson(req); } catch { return sendJson(res, 400, { error: 'Некорректный ответ на предложение.' }); }
    user.save = user.save || initialSave();
    const save = user.save;
    ensureStaffInbox(save);
    const thread = save.staffInbox.find(item => item.id === cleanText(body.dealId, 96));
    if (!thread) return sendJson(res, 404, { error: 'Сообщение или предложение не найдено.' });
    if (thread.status !== 'pending') return sendJson(res, 409, { error: 'По этой сделке решение уже принято.', save, revision: Number(user.staffRevision) || 0 });
    const action = cleanText(body.action, 20);
    const now = Date.now();
    const offer = thread.offer || {};

    if (action === 'reject') {
      thread.status = 'declined';
      addStaffSms(thread, 'owner', 'Спасибо, сделку не согласовываю.');
      addStaffSms(thread, 'contact', thread.kind === 'purchase' ? 'Понял. Откажусь от этого автомобиля и продолжу искать другие варианты.' : 'Понял. Откажу покупателю и попробуем найти предложение выгоднее.');
      if (thread.kind === 'sale') {
        const car = save.ownedCars.find(item => item.id === offer.carId);
        if (car) car.staffNextSaleAt = now + 45000;
      }
      addStaffLog(save, 'info', 'Владелец отклонил предложение по ' + thread.model + '.', 0, 0);
    } else if (action === 'counter') {
      const counterPrice = roundMoney(Number(body.amount));
      if (!Number.isFinite(counterPrice) || counterPrice < 1000) return sendJson(res, 400, { error: 'Укажи корректную сумму предложения.' });
      if (thread.kind === 'purchase') {
        const currentPrice = Number(offer.purchasePrice) || Number(thread.amount) || 0;
        const sellerFloor = Number(offer.sellerFloor) || roundMoney(currentPrice * .94);
        if (counterPrice >= currentPrice) return sendJson(res, 400, { error: 'Встречная цена должна быть ниже предложения продавца.' });
        addStaffSms(thread, 'owner', 'Предлагаю ' + counterPrice + ' ₽ за ' + thread.model + '.');
        const acceptedPrice = counterPrice >= sellerFloor ? counterPrice : sellerFloor;
        offer.purchasePrice = acceptedPrice;
        offer.marginPct = staffMarginPercent(Number(offer.expectedSalePrice) || Number(offer.marketPrice) * .9, acceptedPrice + (Number(offer.estimatedRepair) || 0));
        thread.amount = acceptedPrice;
        thread.marginPct = Math.round(offer.marginPct * 10) / 10;
        thread.updatedAt = now;
        if (counterPrice >= sellerFloor) {
          addStaffSms(thread, 'contact', 'Продавец согласился на ' + acceptedPrice + ' ₽. Теперь нужна твоя команда на покупку.');
        } else {
          addStaffSms(thread, 'contact', 'Продавец ниже не опускается. Последняя цена — ' + sellerFloor + ' ₽. Согласовать покупку?');
        }
      } else if (thread.kind === 'sale') {
        const currentPrice = Number(offer.salePrice) || Number(thread.amount) || 0;
        const buyerMax = Number(offer.buyerMaxPrice) || currentPrice;
        if (counterPrice <= currentPrice) return sendJson(res, 400, { error: 'Встречная цена должна быть выше предложения покупателя.' });
        addStaffSms(thread, 'owner', 'Предлагаю покупателю ' + counterPrice + ' ₽.');
        if (counterPrice <= buyerMax) {
          const car = save.ownedCars.find(item => item.id === offer.carId);
          if (!car || car.businessStatus !== 'ready-for-sale') return sendJson(res, 409, { error: 'Автомобиль уже недоступен для продажи.' });
          const result = completeStaffSale(save, car, counterPrice, now);
          thread.status = 'completed';
          thread.amount = result.amount;
          thread.marginPct = Math.round(staffMarginPercent(result.amount, result.totalCost) * 10) / 10;
          addStaffSms(thread, 'contact', 'Покупатель согласился на ' + result.amount + ' ₽. Сделка завершена, прибыль ' + result.profit + ' ₽.');
        } else {
          offer.salePrice = buyerMax;
          offer.profit = buyerMax - Number(offer.totalCost || 0);
          offer.marginPct = staffMarginPercent(buyerMax, Number(offer.totalCost) || 0);
          thread.amount = buyerMax;
          thread.marginPct = Math.round(offer.marginPct * 10) / 10;
          addStaffSms(thread, 'contact', 'Покупатель не может подняться до этой суммы. Его окончательное предложение — ' + buyerMax + ' ₽. Решать тебе.');
        }
      } else {
        return sendJson(res, 400, { error: 'Неизвестный тип сделки.' });
      }
    } else if (action === 'approve') {
      if (thread.kind === 'purchase') {
        const purchasePrice = roundMoney(Number(offer.purchasePrice) || Number(thread.amount));
        const capacity = Math.max(1, Math.min(100, Number(save.companyLevel) || 1));
        const activeAlreadyStored = !!save.activeInventoryId && save.ownedCars.some(car => car.id === save.activeInventoryId);
        const used = save.ownedCars.length + (save.carOwned && !save.carSold && !activeAlreadyStored ? 1 : 0);
        if (used >= capacity) return sendJson(res, 409, { error: 'Нет свободного гаражного места для этой покупки.' });
        if (Number(save.cash || 0) < purchasePrice) return sendJson(res, 409, { error: 'Не хватает денег на покупку.' });
        completeStaffPurchase(save, offer, purchasePrice, now);
        thread.status = 'completed';
        thread.amount = purchasePrice;
        thread.marginPct = Math.round(Number(offer.marginPct || thread.marginPct) * 10) / 10;
        addStaffSms(thread, 'owner', 'Одобряю покупку ' + thread.model + ' за ' + purchasePrice + ' ₽.');
        addStaffSms(thread, 'contact', 'Отлично, договорились. Оформляю покупку и отправляю автомобиль к тебе в автосалон.');
      } else if (thread.kind === 'sale') {
        const car = save.ownedCars.find(item => item.id === offer.carId);
        if (!car || car.businessStatus !== 'ready-for-sale') return sendJson(res, 409, { error: 'Автомобиль уже недоступен для продажи.' });
        const result = completeStaffSale(save, car, Number(offer.salePrice) || Number(thread.amount), now);
        thread.status = 'completed';
        thread.amount = result.amount;
        thread.marginPct = Math.round(staffMarginPercent(result.amount, result.totalCost) * 10) / 10;
        addStaffSms(thread, 'owner', 'Принимаю предложение покупателя за ' + result.amount + ' ₽.');
        addStaffSms(thread, 'contact', 'Покупатель подтвердил сделку. Деньги зачислены компании, автомобиль продан.');
      } else {
        return sendJson(res, 400, { error: 'Неизвестный тип сделки.' });
      }
    } else {
      return sendJson(res, 400, { error: 'Выбери действие: approve, reject или counter.' });
    }

    thread.updatedAt = now;
    user.staffRevision = (Number(user.staffRevision) || 0) + 1;
    persist();
    return sendJson(res, 200, { ok: true, save, revision: user.staffRevision });
  }

  if (req.method === 'GET' && url.pathname === '/scrapyard/current') {
    const user = authUser(req);
    if (!user) return sendJson(res, 401, { error: 'Требуется вход в аккаунт.' });
    if (!playerIsNearScrapyard(user.id)) return sendJson(res, 403, { error: 'Подойди к Борису на свалке, чтобы участвовать в торгах.' });
    const lot = currentScrapyardLot();
    return sendJson(res, 200, { lot: publicScrapyardLot(lot, user), save: user.save || initialSave(), revision: Number(user.scrapyardRevision) || 0 });
  }

  if (req.method === 'POST' && url.pathname === '/scrapyard/bid') {
    const user = authUser(req);
    if (!user) return sendJson(res, 401, { error: 'Требуется вход в аккаунт.' });
    if (!playerIsNearScrapyard(user.id)) return sendJson(res, 403, { error: 'Чтобы предложить цену, нужно находиться рядом с приёмщиком Борисом.' });
    let body;
    try { body = await readJson(req); } catch { return sendJson(res, 400, { error: 'Некорректная ставка.' }); }
    const lot = currentScrapyardLot();
    if (body.lotId !== lot.id || lot.status !== 'open' || lot.endsAt <= Date.now()) {
      return sendJson(res, 409, { error: 'Этот автомобиль уже передан победителю или торги завершены.', lot: publicScrapyardLot(lot, user) });
    }
    user.save = user.save || initialSave();
    user.save.ownedCars = Array.isArray(user.save.ownedCars) ? user.save.ownedCars : [];
    const garageCapacity = Math.max(1, Math.min(100, Number(user.save.companyLevel) || 1));
    if (user.save.ownedCars.length >= garageCapacity) {
      return sendJson(res, 409, { error: 'Гараж заполнен (' + garageCapacity + '/' + garageCapacity + '). Освободи место перед ставкой.' });
    }
    const amount = Math.round(Number(body.amount) / 1000) * 1000;
    const bids = Object.values(lot.bids || {}).sort((a, b) => b.amount - a.amount || a.placedAt - b.placedAt);
    const leader = bids[0] || null;
    const previousOwnBid = lot.bids?.[user.id]?.amount || 0;
    const minBid = leader
      ? (leader.userId === user.id ? previousOwnBid + 1000 : leader.amount + Math.max(5000, Math.round(leader.amount * 0.025)))
      : lot.openingPrice;
    if (!Number.isFinite(amount) || amount < minBid) {
      return sendJson(res, 400, { error: 'Минимальное предложение сейчас ' + roundMoney(minBid) + ' ₽.', lot: publicScrapyardLot(lot, user) });
    }
    if (amount > Number(user.save.cash || 0)) {
      return sendJson(res, 409, { error: 'На счёте недостаточно денег для такой ставки.' });
    }
    lot.bids = lot.bids || {};
    lot.bids[user.id] = {
      userId: user.id,
      companyName: cleanText(user.companyName || user.displayName, 48, 'Игрок'),
      amount,
      placedAt: Date.now()
    };
    const newLeader = Object.values(lot.bids).sort((a, b) => b.amount - a.amount || a.placedAt - b.placedAt)[0];
    lot.leaderId = newLeader.userId;
    lot.leaderName = newLeader.companyName;
    lot.currentBid = newLeader.amount;
    if (lot.endsAt - Date.now() < 10000) lot.endsAt = Date.now() + 10000;
    persist();
    return sendJson(res, 200, {
      ok: true,
      leading: newLeader.userId === user.id,
      message: newLeader.userId === user.id ? 'Предложение принято. Пока ты лидируешь.' : 'Ставка сохранена, но лидирует другой игрок.',
      lot: publicScrapyardLot(lot, user)
    });
  }

  if (req.method === 'GET' && url.pathname === '/auction/current') {
    const user = authUser(req);
    if (!user) return sendJson(res, 401, { error: 'Требуется вход в аккаунт.' });
    return sendJson(res, 200, { auction: publicAuction(currentAuction()) });
  }

  if (req.method === 'POST' && url.pathname === '/auction/bid') {
    const user = authUser(req);
    if (!user) return sendJson(res, 401, { error: 'Требуется вход в аккаунт.' });
    let body;
    try { body = await readJson(req); } catch { return sendJson(res, 400, { error: 'Некорректная ставка.' }); }
    const lot = currentAuction();
    if (body.auctionId !== lot.id || lot.status !== 'open' || lot.endsAt <= Date.now()) {
      return sendJson(res, 409, { error: 'Торги по этому лоту уже завершены.', auction: publicAuction(lot) });
    }
    const amount = Math.round(Number(body.amount));
    const minBid = lot.currentBid + Math.max(5000, Math.round(lot.currentBid * .025));
    if (!Number.isFinite(amount) || amount < minBid) return sendJson(res, 400, { error: 'Ставка ниже минимальной.', auction: publicAuction(lot) });
    const cash = Number(user.save?.cash || 0);
    if (amount > cash) return sendJson(res, 409, { error: 'На счёте недостаточно денег для такой ставки.' });

    lot.currentBid = amount;
    lot.leader = user.id;
    lot.leaderName = user.companyName;

    const botCanBid = amount < lot.botCeiling;
    const botChoosesToBid = botCanBid && Math.random() < .72;
    if (botChoosesToBid) {
      lot.currentBid = Math.min(lot.botCeiling, amount + Math.max(5000, Math.round(amount * (.025 + Math.random() * .025))));
      lot.leader = 'bot';
      lot.leaderName = lot.botName;
      lot.endsAt = Math.max(lot.endsAt, Date.now() + 18000);
      persist();
      return sendJson(res, 200, { ok: true, outbidByBot: true, auction: publicAuction(lot), message: lot.botName + ' перебили твою ставку.' });
    }

    lot.endsAt = Math.max(lot.endsAt, Date.now() + 12000);
    persist();
    return sendJson(res, 200, { ok: true, leading: true, auction: publicAuction(lot), message: 'Твоя ставка принята. Ты лидируешь.' });
  }

  if (req.method === 'POST' && url.pathname === '/auction/claim') {
    const user = authUser(req);
    if (!user) return sendJson(res, 401, { error: 'Требуется вход в аккаунт.' });
    let body;
    try { body = await readJson(req); } catch { return sendJson(res, 400, { error: 'Некорректный запрос на получение лота.' }); }
    const lot = currentAuction();
    if (body.auctionId !== lot.id) return sendJson(res, 409, { error: 'Этот лот уже сменился.' });
    if (lot.status !== 'open' || lot.endsAt > Date.now()) return sendJson(res, 409, { error: 'Торги ещё идут.' });
    if (lot.leader !== user.id) return sendJson(res, 409, { error: 'Ты не выиграл этот аукцион.' });
    // Check garage capacity before charging the winning bid.
    user.save.ownedCars = Array.isArray(user.save.ownedCars) ? user.save.ownedCars : [];
    const garageCapacity = Math.max(1, Math.min(100, Number(user.save.companyLevel) || 1));
    if (user.save.ownedCars.length >= garageCapacity) {
      return sendJson(res, 409, { error: 'Гараж заполнен: на уровне ' + garageCapacity + ' доступно ' + garageCapacity + ' мест. Продай автомобиль или повысь уровень автосалона.' });
    }
    const total = lot.currentBid + lot.fees;
    if (Number(user.save?.cash || 0) < total) return sendJson(res, 409, { error: 'Не хватает денег на оплату ставки и сборов.' });
    user.save.cash -= total;
    // The car stays in inventory until activated; its cost is applied when it enters the active deal.
    user.save.ownedCars.push({
      id: lot.vehicleId + '-' + randomUUID().slice(0, 8),
      model: lot.name,
      category: lot.category,
      purchasePrice: lot.currentBid,
      fees: lot.fees,
      marketPrice: lot.marketPrice,
      condition: lot.condition,
      engineCondition: lot.engineCondition,
      bodyCondition: lot.bodyCondition,
      estimatedRepair: lot.repairCost,
      purchasedAt: new Date().toISOString(),
      source: 'auction'
    });
    lot.status = 'sold';
    lot.winnerName = user.companyName;
    lot.botCeiling = 0;
    persist();
    return sendJson(res, 200, { ok: true, paid: total, vehicle: user.save.ownedCars.at(-1), save: user.save, auction: publicAuction(lot) });
  }

  return sendJson(res, 404, { error: 'Not found' });
}

const server = http.createServer((req, res) => {
  Promise.resolve(handleHttp(req, res)).catch(error => {
    process.stderr.write('AUTO_EMPIRE_HTTP_ERROR=' + error.message + '\n');
    if (!res.headersSent) sendJson(res, 500, { error: 'Внутренняя ошибка сервера.' });
    else res.end();
  });
});

const online = new Map();
const sockets = new Map();
function playerIsNearScrapyard(userId) {
  const ws = online.get(userId);
  const player = ws ? sockets.get(ws) : null;
  if (!player || !player.state) return false;
  const state = player.state;
  const x = state.inVehicle ? state.carX : state.x;
  const z = state.inVehicle ? state.carZ : state.z;
  return Math.hypot(Number(x) - 4.5, Number(z) - 115) <= 11;
}
const wss = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });

function send(ws, value) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(value));
}

function normalNumber(value, fallback = 0, min = -100, max = 100) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
}

function normalizePosition(input) {
  return {
    x: normalNumber(input.x, 0, -400, 400),
    z: normalNumber(input.z, 0, -400, 400),
    rotation: normalNumber(input.rotation, 0, -Math.PI * 8, Math.PI * 8),
    inVehicle: input.inVehicle === true,
    carX: normalNumber(input.carX, 0, -400, 400),
    carZ: normalNumber(input.carZ, 0, -400, 400),
    carRotation: normalNumber(input.carRotation, 0, -Math.PI * 8, Math.PI * 8),
    vehicleModel: ['sedan', 'hatch', 'truck'].includes(input.vehicleModel) ? input.vehicleModel : 'sedan'
  };
}

server.on('upgrade', (req, socket, head) => {
  let url;
  try { url = new URL(req.url, 'http://127.0.0.1'); }
  catch { socket.destroy(); return; }
  if (url.pathname !== '/ws/') {
    socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, url));
});

wss.on('connection', (ws, url) => {
  const user = findUserByToken(url.searchParams.get('token') || '');
  if (!user) {
    send(ws, { type: 'unauthorized', message: 'Войди в аккаунт.' });
    ws.close(1008, 'Unauthorized');
    return;
  }

  const existing = online.get(user.id);
  if (existing && existing !== ws) existing.close(1000, 'Reconnected from another tab');
  if (!existing && online.size >= MAX_PLAYERS) {
    send(ws, { type: 'full', capacity: MAX_PLAYERS });
    ws.close(1013, 'Room is full');
    return;
  }

  const player = {
    id: user.id,
    name: user.displayName,
    companyName: user.companyName,
    dealershipSlot: user.dealershipSlot,
    state: {
      x: -31 + (user.dealershipSlot - 1) * 2,
      z: -16,
      rotation: 0,
      inVehicle: false,
      carX: 0,
      carZ: 0,
      carRotation: 0,
      vehicleModel: 'sedan'
    }
  };
  online.set(user.id, ws);
  sockets.set(ws, player);
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  send(ws, {
    type: 'welcome',
    id: user.id,
    maxPlayers: MAX_PLAYERS,
    player: { id: user.id, name: user.displayName, companyName: user.companyName, dealershipSlot: user.dealershipSlot },
    players: [...sockets.values()].filter(item => item.id !== user.id)
  });

  ws.messageWindowStart = Date.now();
  ws.messageCount = 0;
  ws.on('message', raw => {
    const now = Date.now();
    if (now - ws.messageWindowStart >= 1000) {
      ws.messageWindowStart = now;
      ws.messageCount = 0;
    }
    ws.messageCount += 1;
    if (ws.messageCount > MAX_MESSAGES_PER_SECOND) {
      ws.close(1008, 'Rate limit');
      return;
    }
    let message;
    try { message = JSON.parse(raw.toString()); } catch { return; }
    if (message?.type !== 'state' || !message.state || typeof message.state !== 'object') return;
    player.state = normalizePosition(message.state);
  });

  const remove = () => {
    if (online.get(user.id) === ws) online.delete(user.id);
    sockets.delete(ws);
  };
  ws.on('close', remove);
  ws.on('error', remove);
});

const broadcast = setInterval(() => {
  if (online.size === 0) return;
  const snapshot = JSON.stringify({
    type: 'snapshot',
    players: [...sockets.values()]
  });
  for (const ws of wss.clients) {
    if (ws.readyState === WebSocket.OPEN) ws.send(snapshot);
  }
}, 100);

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.alive === false) {
      ws.terminate();
      continue;
    }
    ws.alive = false;
    ws.ping();
  }
}, 20000);

const staffOperationsLoop = setInterval(() => {
  let changed = false;
  for (const user of store.users) {
    if (processStaffOperationsForUser(user)) changed = true;
  }
  if (changed) persist();
}, 10000);

const scrapyardLoop = setInterval(() => {
  const lot = store.scrapyard;
  if (lot && lot.status === 'open' && lot.endsAt <= Date.now()) currentScrapyardLot();
  else if (lot && lot.status !== 'open' && lot.nextArrivalAt <= Date.now()) currentScrapyardLot();
}, 1000);

const auctionBotLoop = setInterval(() => {
  const lot = store.auction;
  if (!lot || lot.status !== 'open' || lot.endsAt <= Date.now()) return;
  const playerIsLeading = store.users.some(user => user.id === lot.leader);
  if (!playerIsLeading || lot.currentBid >= lot.botCeiling) return;
  if (Math.random() > 0.24) return;
  const increment = Math.max(5000, Math.round(lot.currentBid * (0.025 + Math.random() * 0.025)));
  const nextBid = Math.min(lot.botCeiling, lot.currentBid + increment);
  if (nextBid <= lot.currentBid) return;
  lot.currentBid = nextBid;
  lot.leader = 'bot';
  lot.leaderName = lot.botName;
  lot.endsAt = Math.max(lot.endsAt, Date.now() + 14000);
  persist();
}, 5500);

function shutdown() {
  clearInterval(broadcast);
  clearInterval(heartbeat);
  clearInterval(auctionBotLoop);
  clearInterval(scrapyardLoop);
  clearInterval(staffOperationsLoop);
  for (const ws of wss.clients) ws.close(1001, 'Server restarting');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
server.listen(PORT, HOST, () => {
  process.stdout.write('AUTO_EMPIRE_MULTIPLAYER_LISTENING=' + HOST + ':' + PORT + ' CAPACITY=' + MAX_PLAYERS + '\n');
});
