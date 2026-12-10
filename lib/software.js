const NON_SOFTWARE = [
  /\bphysical design\b/,
  /\bgpu\b/,
  /\bvlsi\b/,
  /\brtl\b/,
  /\bfpga\b/,
  /\basic\b/,
  /\banalog\b/,
  /\bsemiconductor\b/,
  /\bsemicon\b/,
  /\bchip\b/,
  /\bmechanical\b/,
  /\belectrical\b/,
  /\bcivil\b/,
  /\bstructural\b/,
  /\bautomotive\b/,
  /\bautomobile\b/,
  /\bchassis\b/,
  /\bpowertrain\b/,
  /\bhydraulics\b/,
  /\bfleet\b/,
  /\bmachine head\b/,
  /\bsolar\b/,
  /\bbess\b/,
  /\bplastics\b/,
  /\bpeb\b/,
  /\berection\b/,
  /\broads\b/,
  /\bwater projects?\b/,
  /\bgeotechnic\b/,
  /\bpharmacovigilance\b/,
  /\bbiotech\b/,
  /\belectronics\b/,
  /\bcost engineering\b/,
  /\bapplications engineering\b/,
  /\bdesign engineering\b/,
  /\bdesign head\b/,
  /\bcondition monitoring\b/,
  /\bpreventive maintenance\b/,
  /\bwiring\b/,
  /\bdetailed design\b/,
  /\btrucks?\b/,
  /\bresidency\b/,
];

const NOT_ENGINEERING = [
  /\bsales\b/,
  /\bteacher\b/,
  /\bpreschool\b/,
  /\bdaycare\b/,
  /\bpsychology\b/,
  /\bfp a\b/,
  /\bfpa\b/,
  /\borganic growth\b/,
  /\bhead of growth\b/,
  /\bsix sigma\b/,
  /\bopex\b/,
  /\becom head\b/,
  /\brisk head\b/,
  /\binsurance\b/,
  /\bfinancial crime\b/,
  /\bbusiness analyst\b/,
  /\bsenior ba\b/,
  /\bhead office\b/,
  /\bhead of the department\b/,
];

const SOFTWARE = /\b(engineering|software|technology|platform|developer|sre|devops|data|cloud|ai|ml|machine learning|backend|frontend|fullstack|full stack|saas|mainframe|cyber|reliability|infrastructure|information technology)\b/;

export function normalizeRole(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/&/g, " ")
    .replace(/[^a-z0-9+]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function matches(text, patterns) {
  return patterns.some((pattern) => pattern.test(text));
}

export function isSoftwareRole(job) {
  const title = normalizeRole(job?.title);
  const company = normalizeRole(job?.company);
  const text = `${title} ${company}`.trim();
  if (!title) return false;
  if (matches(text, NON_SOFTWARE) || matches(text, NOT_ENGINEERING)) return false;
  return SOFTWARE.test(title);
}
