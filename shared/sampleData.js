// Seeded cross-border demo story. Every record shows off one feature.
// Account: an Indian startup's corporate card that settles in INR (GUESS: swap ACCOUNT_CCY to MXN/EUR etc. if you prefer).
// Settled amounts are generated from DEMO_RATES with an explicit bank FX markup, so the story is deterministic.
import { fallbackRate } from './fx.js';

export const ACCOUNT_CCY = 'INR';
export const BASE_CCY = 'USD'; // KPI reporting currency

const settle = (amount, ccy, markup) => Math.round(amount * fallbackRate(ccy, ACCOUNT_CCY) * (1 + markup) * 100) / 100;

export const SAMPLE_DOCUMENTS = [
  { id: 'doc-amazon', docType: 'INVOICE', vendor: 'Amazon.com Services LLC', date: '2026-11-03', amount: 120.0, currency: 'USD', taxId: 'US 91-1646860',
    lineItems: [{ description: 'USB-C docking stations x2', amount: 120.0 }], note: 'Bank descriptor "AMZN MKTP US" only matches via alias + normalization' },
  { id: 'doc-aws', docType: 'INVOICE', vendor: 'Amazon Web Services EMEA SARL', date: '2026-11-01', amount: 450.0, currency: 'EUR', taxId: 'LU26888617',
    lineItems: [{ description: 'EC2 + S3, October usage', amount: 450.0 }], note: 'EUR invoice settled in INR' },
  { id: 'doc-figma', docType: 'INVOICE', vendor: 'Figma, Inc.', date: '2026-11-07', amount: 45.0, currency: 'USD', taxId: 'US 46-2581386',
    lineItems: [{ description: 'Professional plan, 3 editors', amount: 45.0 }], note: '5.2% hidden FX markup -> flagged' },
  { id: 'doc-notion', docType: 'INVOICE', vendor: 'Notion Labs Inc', date: '2026-11-10', amount: 96.0, currency: 'USD', taxId: 'US 47-1983256',
    lineItems: [{ description: 'Team plan, annual seat top-up', amount: 96.0 }], note: 'Charge settled 4 days later, still auto-matched' },
  { id: 'doc-gcloud', docType: 'INVOICE', vendor: 'Google Cloud EMEA Ltd', date: '2026-11-12', amount: 210.0, currency: 'EUR', taxId: 'IE 3668997OH',
    lineItems: [{ description: 'Cloud Run + Firestore', amount: 210.0 }] },
  { id: 'doc-wework', docType: 'INVOICE', vendor: 'WeWork UK Ltd', date: '2026-11-15', amount: 300.0, currency: 'GBP', taxId: 'GB 211 9341 67',
    lineItems: [{ description: 'Hot desk, London, 1 month', amount: 300.0 }], note: '3.5% markup -> lands in Review instead of failing' },
  { id: 'doc-canva', docType: 'RECEIPT', vendor: 'Canva Pty Ltd', date: '2026-11-18', amount: 15.0, currency: 'USD', taxId: 'AU 80 158 929 938',
    lineItems: [{ description: 'Canva Pro monthly', amount: 15.0 }] },
  { id: 'doc-linear', docType: 'INVOICE', vendor: 'Linear Orbit Inc', date: '2026-11-21', amount: 20.0, currency: 'USD', taxId: 'US 84-2251937',
    lineItems: [{ description: 'Standard plan', amount: 20.0 }], note: 'Bank charged twice -> second charge flagged as duplicate' },
  { id: 'doc-bluedart', docType: 'RECEIPT', vendor: 'Blue Dart Express Ltd', date: '2026-11-19', amount: 2360.0, currency: 'INR', taxId: '27AAACB0446L1ZS',
    lineItems: [{ description: 'Courier, Mumbai to Berlin', amount: 2000.0 }, { description: 'GST 18%', amount: 360.0 }], note: 'Domestic, same currency' },
  { id: 'doc-microsoft', docType: 'INVOICE', vendor: 'Microsoft Ireland Operations Ltd', date: '2026-11-24', amount: 128.0, currency: 'EUR', taxId: 'IE 8256796U',
    lineItems: [{ description: 'Azure OpenAI credits', amount: 128.0 }], note: '"MSFT *AZURE" + 5.5% markup -> Review + high fee' },
  { id: 'doc-zoom', docType: 'INVOICE', vendor: 'Zoom Video Communications', date: '2026-11-25', amount: 15.99, currency: 'USD', taxId: 'US 61-1648780',
    lineItems: [{ description: 'Pro monthly', amount: 15.99 }], note: 'Invoice with no card charge yet' },
];

export const SAMPLE_TRANSACTIONS = [
  { id: 'txn-01', date: '2026-11-05', description: 'AMZN MKTP US*2K4LP9', amount: settle(120, 'USD', 0.018), currency: ACCOUNT_CCY },
  { id: 'txn-02', date: '2026-11-02', description: 'AWS EMEA aws.amazon.co LU', amount: settle(450, 'EUR', 0.012), currency: ACCOUNT_CCY },
  { id: 'txn-03', date: '2026-11-08', description: 'FIGMA.COM SAN FRANCISCO', amount: settle(45, 'USD', 0.052), currency: ACCOUNT_CCY },
  { id: 'txn-04', date: '2026-11-14', description: 'NOTION LABS NOTION.SO', amount: settle(96, 'USD', 0.015), currency: ACCOUNT_CCY },
  { id: 'txn-05', date: '2026-11-13', description: 'GOOGLE *CLOUD 4F7K', amount: settle(210, 'EUR', 0.02), currency: ACCOUNT_CCY },
  { id: 'txn-06', date: '2026-11-17', description: 'WEWORK LONDON GB', amount: settle(300, 'GBP', 0.035), currency: ACCOUNT_CCY },
  { id: 'txn-07', date: '2026-11-18', description: 'CANVA* I04512-88', amount: settle(15, 'USD', 0.01), currency: ACCOUNT_CCY },
  { id: 'txn-08', date: '2026-11-20', description: 'BLUEDART EXPRESS MUMBAI', amount: 2360.0, currency: ACCOUNT_CCY },
  { id: 'txn-09', date: '2026-11-20', description: 'SLACK T03XQ DUBLIN', amount: 7450.0, currency: ACCOUNT_CCY },
  { id: 'txn-10', date: '2026-11-21', description: 'LINEAR.APP SAN FRANCISCO', amount: settle(20, 'USD', 0.015), currency: ACCOUNT_CCY },
  { id: 'txn-11', date: '2026-11-22', description: 'LINEAR.APP SAN FRANCISCO', amount: settle(20, 'USD', 0.015), currency: ACCOUNT_CCY },
  { id: 'txn-12', date: '2026-11-26', description: 'MSFT *AZURE', amount: settle(128, 'EUR', 0.055), currency: ACCOUNT_CCY },
];
