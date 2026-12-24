// Writes a FICTIONAL test list for trying the importer or load-testing the catalogue screens.
// Names, codes and prices are made up. It contains no reference ranges, units or clinical content.
// Usage: node scripts/make-lab-sample-catalogue.mjs [count] > sample.csv      (default 700, max 1000)
const count = Math.min(1000, Math.max(1, Number(process.argv[2]) || 700));
const samples = ["blood", "urine", "stool", "swab", "other"];
const lines = ["name,code,price,category,sampleType,turnaroundHours,gstPercent,fasting,preparation"];
for (let i = 1; i <= count; i++) {
  const n = String(i).padStart(4, "0");
  lines.push(`Sample test ${n} (fictional),S${n},${100 + (i % 37) * 10},Sample group ${(i % 8) + 1},${samples[i % samples.length]},${[4, 6, 24, 48][i % 4]},0,${i % 10 === 0 ? "yes" : "no"},${i % 10 === 0 ? "Fasting instructions go here" : ""}`);
}
process.stdout.write(lines.join("\n") + "\n");
