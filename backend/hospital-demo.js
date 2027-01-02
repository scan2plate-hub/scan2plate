/* Fictional data for a demo hospital, so a person trying the portal sees a working queue instead of empty screens.
   Everything is obviously made up ("Demo Patient ...", "(fictional)"), phone numbers are not real numbers, and clinical text is
   placeholder wording: it is not medical advice and is not meant to look like it. Written straight to the same paths and in the
   same shape the hospital API writes, so the real routes read it (a test drives them against it). Only ever used by the Super
   Admin demo; the demo business runs a 14-day trial and ends by itself. */
import { todayIST, financialYear, invoiceNumber, uhid } from "../public/js/hospital-core.js";

const PATIENTS = [
  ["Demo Patient One", "female", 34], ["Demo Patient Two", "male", 61], ["Demo Patient Three", "female", 8],
  ["Demo Patient Four", "male", 45], ["Demo Patient Five", "female", 72], ["Demo Patient Six", "male", 29]
];

export async function seedHospitalDemo({ db, FieldValue, businessId, doctorUid = "", now = new Date() }) {
  const day = todayIST(now), fy = financialYear(day), stamp = FieldValue.serverTimestamp();
  const priv = name => `hospitalData/${businessId}/${name}`;
  const doctors = [
    { name: "Demo Physician", speciality: "General medicine (fictional)", fee: 300, gstPercent: 0, maxPerDay: 0, hsn: "999312", active: true, registrationNumber: "DEMO-0001", userUid: doctorUid },
    { name: "Demo Paediatrician", speciality: "Children (fictional)", fee: 400, gstPercent: 0, maxPerDay: 0, hsn: "999312", active: true, registrationNumber: "DEMO-0002" }
  ];
  const docIds = [];
  for (const d of doctors) {
    const ref = db.collection(`restaurants/${businessId}/hospital_doctors`).doc();
    await ref.set({ ...d, demo: true, createdAt: stamp, updatedAt: stamp }); docIds.push(ref.id);
  }
  const patients = [];
  for (const [i, [name, gender, age]] of PATIENTS.entries()) {
    const ref = db.collection(priv("hospital_patients")).doc();
    const data = { name, nameLower: name.toLowerCase(), phone: `000000000${i + 1}`, gender, dob: "", age, guardianName: "", address: "Demo address (fictional)", uhid: uhid(i + 1), registeredOn: day, demo: true, createdBy: "demo", createdAt: stamp, updatedAt: stamp, consent: { given: true, version: "v1", by: "demo", at: stamp } };
    await ref.set(data); patients.push({ id: ref.id, ...data });
  }
  await db.doc(`restaurants/${businessId}/counters/hospital-uhid`).set({ next: PATIENTS.length + 1, updatedAt: stamp }, { merge: true });

  // Today's queue: Dr Physician has three (one waiting, one with the doctor, one done); Dr Paediatrician has one waiting.
  const plan = [[0, 0, "waiting", 1], [1, 0, "in-consult", 2], [2, 0, "done", 3], [3, 1, "waiting", 1]];
  const visits = [];
  for (const [p, d, status, token] of plan) {
    const doctor = doctors[d], patient = patients[p], id = `${patient.id}_${docIds[d]}_${day}`;
    const visit = { patientId: patient.id, uhid: patient.uhid, patientName: patient.name, doctorId: docIds[d], doctorName: doctor.name, speciality: doctor.speciality, date: day, token, status, fee: doctor.fee, gstPercent: 0, hsn: "999312", billId: "", demo: true, createdBy: "demo", createdAt: stamp, updatedAt: stamp };
    await db.doc(`${priv("hospital_visits")}/${id}`).set(visit); visits.push({ id, ...visit });
  }
  await db.doc(`${priv("hospital_tokens")}/${docIds[0]}_${day}`).set({ next: 4, doctorId: docIds[0], date: day, updatedAt: stamp });
  await db.doc(`${priv("hospital_tokens")}/${docIds[1]}_${day}`).set({ next: 2, doctorId: docIds[1], date: day, updatedAt: stamp });

  // One finished consultation with a prescription, in placeholder wording, so the clinical screens have something to show.
  const done = visits[2];
  await db.doc(`${priv("hospital_consultations")}/${done.id}`).set({ visitId: done.id, patientId: done.patientId, uhid: done.uhid, doctorId: done.doctorId, date: day, revision: 1, complaints: "Demo complaint (fictional text)", history: "", examination: "Demo examination note (fictional text)", diagnosis: "Demo diagnosis (fictional)", advice: "Demo advice (fictional text)", followUpDate: "", vitals: { pulse: 80, tempC: 37 }, demo: true, createdBy: "demo", createdAt: stamp, updatedBy: "demo", updatedAt: stamp });
  await db.collection(priv("hospital_prescriptions")).doc().set({ number: invoiceNumber("RX", fy, 1), status: "issued", visitId: done.id, patientId: done.patientId, uhid: done.uhid, doctorId: done.doctorId, doctorName: doctors[0].name, doctorRegistration: doctors[0].registrationNumber, date: day, items: [{ name: "Demo tablet (fictional)", strength: "", form: "tablet", dose: "1 tablet", frequency: "1-0-1", route: "", durationDays: 3, quantity: 6, instruction: "Demo instruction", isSos: false }], demo: true, createdBy: "demo", createdAt: stamp });
  await db.doc(`restaurants/${businessId}/counters/hospital-rx-${fy}`).set({ next: 2, updatedAt: stamp }, { merge: true });

  // Two wards, six beds, and one patient already admitted, so the bed board and inpatient list are not empty.
  const wards = [["Demo General Ward (fictional)", "any", 1000], ["Demo Women's Ward (fictional)", "female", 1200]], bedIds = [];
  let firstWardId = "";
  for (const [i, [name, gender, charge]] of wards.entries()) {
    const wref = db.collection(priv("hospital_wards")).doc();
    await wref.set({ name, code: `DW${i + 1}`, floor: "", gender, bedChargePerDay: charge, nursingChargePerDay: 0, active: true, demo: true, createdBy: "demo", createdAt: stamp, updatedAt: stamp });
    if (!i) firstWardId = wref.id;
    for (let n = 1; n <= 3; n++) {
      const bref = db.collection(priv("hospital_beds")).doc();
      await bref.set({ bedNo: `${i ? "W" : "G"}-${n}`, wardId: wref.id, roomId: "", bedChargePerDay: null, active: true, status: "available", admissionId: "", patientId: "", patientName: "", uhid: "", demo: true, createdBy: "demo", createdAt: stamp, updatedAt: stamp });
      bedIds.push(bref.id);
    }
  }
  const inpatient = patients[4], aref = db.collection(priv("hospital_admissions")).doc(), bedRef = db.doc(`${priv("hospital_beds")}/${bedIds[0]}`);
  await aref.set({ admissionNo: invoiceNumber("ADM", fy, 1), patientId: inpatient.id, uhid: inpatient.uhid, patientName: inpatient.name, doctorId: docIds[0], doctorName: doctors[0].name, wardId: firstWardId, roomId: "", bedId: bedIds[0], bedNo: "G-1", admissionType: "planned", attendantName: "Demo Attendant", attendantPhone: "", attendantRelation: "Relative", patientCategory: "General", schemeName: "", schemeCardNumber: "", status: "admitted", admittedDay: day, demo: true, createdBy: "demo", admittedAt: stamp, createdAt: stamp, updatedAt: stamp });
  await bedRef.set({ status: "occupied", admissionId: aref.id, patientId: inpatient.id, patientName: inpatient.name, uhid: inpatient.uhid, occupiedAt: stamp }, { merge: true });
  await db.doc(`${priv("hospital_patients")}/${inpatient.id}`).set({ activeAdmissionId: aref.id }, { merge: true });
  await db.collection(priv("hospital_bed_events")).doc().set({ kind: "admission", admissionId: aref.id, patientId: inpatient.id, toBedId: bedIds[0], toBedNo: "G-1", by: "demo", at: stamp });
  await db.doc(`restaurants/${businessId}/counters/hospital-admission-${fy}`).set({ next: 2, updatedAt: stamp }, { merge: true });

  // A small price list, and the inpatient's bill: today's bed charge and a deposit, so the billing screens show real figures.
  const tariffs = [["DEMO-DRS", "Dressing (fictional price)", "procedure", 15000, {}], ["DEMO-ECG", "ECG (fictional price)", "investigation", 30000, {}], ["DEMO-XR", "Chest X-ray (fictional price)", "investigation", 50000, {}, "radiology"], ["DEMO-CBC", "Demo blood test (fictional price)", "investigation", 35000, {}, "lab"], ["DEMO-O2", "Oxygen per hour (fictional price)", "oxygen", 10000, { icu: 15000 }], ["DEMO-PHY", "Physiotherapy session (fictional price)", "procedure", 40000, { private: 60000 }]];
  const tariffIds = {};
  for (const [code, name, chargeType, ratePaise, rateByClass, department = ""] of tariffs) { const tref = db.collection(priv("hospital_tariffs")).doc(); tariffIds[code] = tref.id; await tref.set({ code, name, chargeType, department, ratePaise, rateByClass, gstPercent: 0, active: true, demo: true, createdBy: "demo", createdAt: stamp, updatedAt: stamp }); }
  await db.doc(`${priv("hospital_charges")}/bed_${aref.id}_${day}`).set({ admissionId: aref.id, patientId: inpatient.id, tariffId: "", code: "", name: "Bed charge - G-1", chargeType: "bed", quantity: 1, ratePaise: 100000, discountPaise: 0, gstPercent: 0, amountPaise: 100000, dayKey: day, auto: true, reversalOf: "", isReversed: false, postedBy: "demo", createdAt: stamp });
  await db.collection(priv("hospital_payments")).doc().set({ receiptNo: invoiceNumber("IPR", fy, 1), admissionId: aref.id, admissionNo: invoiceNumber("ADM", fy, 1), patientId: inpatient.id, uhid: inpatient.uhid, patientName: inpatient.name, kind: "deposit", mode: "cash", amountPaise: 200000, reference: "", note: "Demo deposit", date: day, demo: true, createdBy: "demo", createdAt: stamp });
  await aref.set({ receivedPaise: 200000 }, { merge: true });
  await db.doc(`restaurants/${businessId}/counters/hospital-ipd-receipt-${fy}`).set({ next: 2, updatedAt: stamp }, { merge: true });

  // Two orders for the inpatient: a blood test waiting for the technician, and an X-ray already reported in placeholder wording.
  const order = (n, code, dept, testName, status, result) => db.collection(priv("hospital_investigations")).doc().set({ number: invoiceNumber(dept === "radiology" ? "RAD" : "LAB", fy, n), department: dept, tariffId: tariffIds[code], testName, priority: "routine", clinicalNote: "Demo order (fictional)", status, patientId: inpatient.id, uhid: inpatient.uhid, patientName: inpatient.name, doctorId: docIds[0], doctorName: doctors[0].name, admissionId: aref.id, admissionNo: invoiceNumber("ADM", fy, 1), visitId: "", billed: false, chargeId: "", amountPaise: 0, orderedDay: day, orderedBy: "demo", ...(result ? { result, revision: 1, reportedBy: "demo", reportedDay: day } : {}), demo: true, createdAt: stamp, updatedAt: stamp });
  await order(1, "DEMO-CBC", "lab", "Demo blood test (fictional price)", "ordered", null);
  await order(1, "DEMO-XR", "radiology", "Chest X-ray (fictional price)", "reported", { rows: [], findings: "Demo findings (fictional text, not a real report)", impression: "Demo impression (fictional)", note: "" });
  await db.doc(`restaurants/${businessId}/counters/hospital-inv-lab-${fy}`).set({ next: 2, updatedAt: stamp }, { merge: true });
  await db.doc(`restaurants/${businessId}/counters/hospital-inv-radiology-${fy}`).set({ next: 2, updatedAt: stamp }, { merge: true });

  // Nursing observations, an emergency board, and a theatre booking for tomorrow: all fictional.
  await db.collection(priv("hospital_nursing")).doc().set({ kind: "observation", admissionId: aref.id, patientId: inpatient.id, values: { temperatureC: 37, pulse: 80, systolic: 118, diastolic: 76, respiratoryRate: 16, spo2: 98, weightKg: "", painScore: 1, intakeMl: "", outputMl: "" }, note: "Demo observation (fictional)", day, time: "08:00", recordedBy: "demo", recordedByRole: "nurse", demo: true, createdAt: stamp });
  const er = (n, name, complaint, triage, status) => db.collection(priv("hospital_emergency")).doc().set({ number: invoiceNumber("ER", fy, n), name, patientId: "", uhid: "", age: "40", gender: "", phone: "", complaint, triage, arrivalMode: "walk_in", broughtBy: "", isMedicoLegal: false, status, arrivedDay: day, arrivedTime: "09:30", demo: true, createdAt: stamp, updatedAt: stamp });
  await er(1, "Demo Emergency Patient A", "Demo complaint (fictional)", 2, "waiting"); await er(2, "Demo Emergency Patient B", "Demo complaint (fictional)", 0, "waiting");
  await db.doc(`restaurants/${businessId}/counters/hospital-er-${fy}`).set({ next: 3, updatedAt: stamp }, { merge: true });
  const tomorrow = todayIST(new Date(now.getTime() + 86_400_000));
  await db.collection(priv("hospital_ot")).doc().set({ number: invoiceNumber("OT", fy, 1), admissionId: aref.id, admissionNo: invoiceNumber("ADM", fy, 1), patientId: inpatient.id, patientName: inpatient.name, uhid: inpatient.uhid, doctorId: docIds[0], doctorName: doctors[0].name, procedure: "Demo procedure (fictional)", theatre: "OT-1", day: tomorrow, time: "10:00", anaesthesia: "", teamNote: "", status: "scheduled", demo: true, createdAt: stamp, updatedAt: stamp });
  await db.doc(`restaurants/${businessId}/counters/hospital-ot-${fy}`).set({ next: 2, updatedAt: stamp }, { merge: true });

  // Three fictional staff records and yesterday's attendance, so the Staff tab and the reports have something to show.
  const staffIds = [];
  for (const [name, designation, department] of [["Demo Staff Nurse", "Staff nurse", "nursing"], ["Demo Lab Assistant", "Laboratory assistant", "laboratory"], ["Demo Front Desk", "Receptionist", "reception"]]) { const ref = db.collection(priv("hospital_staff")).doc(); staffIds.push([ref.id, name]); await ref.set({ name, designation, department, qualification: "", registrationBody: "", registrationNumber: "", phone: "", joinDay: day, note: "Demo record (fictional)", active: true, demo: true, createdBy: "demo", createdAt: stamp, updatedAt: stamp }); }
  for (const [i, [staffId, staffName]] of staffIds.entries()) await db.doc(`${priv("hospital_attendance")}/${day}_${staffId}`).set({ day, staffId, staffName, status: i === 2 ? "leave" : "present", note: "", markedBy: "demo", updatedAt: stamp });

  await db.doc(`${priv("hospital_settings")}/profile`).set({ establishmentType: "hospital", registrationNumber: "DEMO-REG-0001 (fictional)", registrationAuthority: "Demo authority (fictional)", gstin: "", declaredBeds: 6, contactName: "Demo Contact", contactPhone: "", emergencyPhone: "", printFooter: "Demo hospital: all records are fictional.", updatedBy: "demo", updatedAt: stamp });

  // A small fictional pharmacy: one drug in good stock, one low (to show the reorder flag), one with an expired batch (never dispensed).
  const month = n => { const d = new Date(`${day}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };
  const drugs = [["Demo Tablet A (fictional)", "tablet", 20, [["DEMOA1", 14, 400, 150], ["DEMOA0", 5, 60, 150]]], ["Demo Syrup B (fictional)", "syrup", 10, [["DEMOB1", 18, 6, 4500]]], ["Demo Capsule C (fictional)", "capsule", 20, [["DEMOC0", -3, 300, 250]]]];
  for (const [name, form, reorderLevel, batchList] of drugs) {
    const dref = db.collection(priv("hospital_drugs")).doc();
    await dref.set({ code: "", name, genericName: "", form, strength: "", unit: "", manufacturer: "", hsn: "", gstPercent: 0, reorderLevel, isScheduleH: false, isNarcotic: false, active: true, demo: true, createdBy: "demo", createdAt: stamp, updatedAt: stamp });
    for (const [batchNo, plus, quantity, ratePaise] of batchList) await db.doc(`${priv("hospital_batches")}/${dref.id}_${batchNo}`).set({ drugId: dref.id, drugName: name, batchNo, expiryMonth: month(plus), quantity, costPaise: 0, ratePaise, mrpPaise: 0, supplier: "Demo supplier (fictional)", receivedDay: day, demo: true, createdBy: "demo", createdAt: stamp, updatedAt: stamp });
  }
  return { doctors: docIds, patients: patients.length, visits: visits.length, beds: bedIds.length };
}
