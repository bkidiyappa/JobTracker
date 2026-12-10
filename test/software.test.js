import test from "node:test";
import assert from "node:assert/strict";
import { isSoftwareRole } from "../lib/software.js";

const cases = [
  ["Sr Engineer Fleet Engineering RCA Leader, Machine Head", "GE VERNOVA", false],
  ["Head Automotive Engineering GCC Talent Solutions", "Layam", false],
  ["Head Engineering | Leading Automobile MNC", "Hindco", false],
  ["Head of Engineering/Chief Technology Office with 10+ yrs Exp in SaaS", "Om Sai", true],
  ["Design Head - Electrical & Mechanical Engineering", "Schneider Electric", false],
  ["Practice Head - Forward Deployed AI Engineering", "WOW Softech", true],
  ["Application Manager Engineer - Hydraulics", "Head Hunters", false],
  ["Engineering Head - Solar & BESS", "Chint", false],
  ["Head of Delivery AI Engineering- Fullstack", "Indusind Bank", true],
  ["Director, Software Engineering", "Intuit", true],
  ["Director of Engineering", "Databricks", true],
  ["Director , Engineering (GPU Physical Design)", "Qualcomm", false],
  ["Structural Engineering Manager", "Creative Synergies", false],
  ["Head of Engineering - Backend", "PhonePe", true],
  ["Technical Director - Roads", "WSP", false],
  ["Engineering Manager – Powertrain (MCU) - EV", "AddAptech", false],
  ["VP - Engineering", "BIG City Green Residency", false],
  ["Head Teacher - Klay Preschools and Daycare", "Klay", false],
  ["Ecom head - D2C - Bangalore", "The Organic World", false],
  ["Risk Head", "Vistaar Finance", false],
  ["Chief Technology Officer (CTO) - AI Security", "Nuralx", true],
  ["Director - Head of Infrastructure, Platform & Reliability Engineering", "Mancer", true],
  ["Software Engineering Lead - Java, React, AWS", "Optum", true],
  ["Head of the Department-Electronics & Communication Engineering", "Institute", false],
  ["Director Sales  - (Industrial Automation/ Product Engineering)", "Agiliad", false],
  ["Assistant Vice President", "G4S", false],
  ["Technology Director", "Wells Fargo", true],
  ["Head of Information Technology", "Dezerv", true],
  ["GROUP DIRECTOR, SOFTWARE ENGINEERING", "Walmart", true],
  ["Director Applications Engineering", "Omni Design", false],
  ["Head of Chassis & Wiring, Conventional Trucks Engineering (CTE)", "Volvo", false],
  ["DGM/GM – Detailed Design/Engineering (Water Projects)", "Assystem", false],
  ["Pharmacovigilance Head", "Hindco", false],
  ["Senior Engineering Manager", "Altimetrik", true],
  ["Backend - Engineering Manager PML", "Paytm", true],
  ["Head of Machine Learning", "Saral", true],
  ["Head of Tech Ops", "Alstom Transportation", false],
];

for (const [title, company, expected] of cases) {
  test(`${expected ? "keeps" : "drops"} ${title}`, () => {
    assert.equal(isSoftwareRole({ title, company }), expected);
  });
}
