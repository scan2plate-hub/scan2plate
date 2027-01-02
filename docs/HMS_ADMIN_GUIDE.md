# Hospital guide for owners and managers

Plain steps for running a hospital in SCAN2PLATE. The product is **not on public sale yet**: today it runs only as a staging or demo hospital.

## First day

1. Open **My Businesses** and choose the hospital.
2. **Setup**: fill in the hospital's details (type, registration number, GSTIN if you have one, contacts, footer for printed papers). The list on that page shows what is still missing.
3. **Doctors**: add each doctor with fee and registration number.
4. **Team**: add each person with their own email and role. Never share a login: the log shows who did what.
5. **Doctors** again: link each doctor to their login. Without the link they cannot open their patients.
6. **Beds & IPD**: add wards, then rooms, then beds. Set the daily bed and nursing charge.
7. Add your price list (tests, procedures, other charges), then pharmacy stock if you run one.

Ask your accountant which GST rate applies to each charge. The software uses the rate you enter.

## Which role to give

| Person | Role | Cannot |
|---|---|---|
| Front desk | Receptionist | read clinical notes, void receipts |
| Consultant | Doctor | open another doctor's patients' notes, collect money |
| Ward staff | Nurse | prescribe, collect money |
| Accounts | Accountant | register patients, read clinical notes |
| Medical store | Pharmacist | see diagnoses, collect consultation fees |
| Lab or X-ray | Laboratory technician | order tests, see bills |
| Administrator | Hospital manager | read clinical notes |

When someone leaves, remove them in **Team** the same day.

## Every day

- **OPD**: search the patient, or register them (read out the consent wording first). Book the visit, then *Call in*, *Done*, and collect the fee.
- **Admit**: Beds & IPD → choose patient, doctor and a free bed. Bed charges are added for each day by themselves.
- **Discharge**: settle the bill first. A manager can allow a balance, with a note. The bed then shows *cleaning* until someone marks it available.
- **Emergency**: register the arrival even if the name is unknown. Staff choose the triage level; the software does not.
- **Reports**: up to 93 days at a time. Save as PDF or CSV.

## Mistakes and how to fix them

| Mistake | Do this |
|---|---|
| Wrong OPD receipt | Receipts → Void, with a reason, then collect again. Numbers are never reused |
| Wrong inpatient charge | Reverse it, with a reason. Both lines stay on the bill |
| Too much collected | Manager records a refund |
| Wrong test result | Record it again with a reason. The earlier one is kept |
| Stock count does not match | Pharmacy → adjust to the counted number, with a reason |
| Same patient registered twice | There is no merge yet. Use one record and tell your team which |

## Patient requests

- **"Give me my data"**: Patients → Export. It holds registration, visits, receipts, admissions and inpatient bills. Clinical papers are printed by the doctor or the owner.
- **"Delete my data"**: Patients → Erase, with a reason. It **cannot be undone**. The patient must be discharged first, with no open visit or emergency case. Receipts and clinical records stay, without the name. Ask your lawyer how long medical records must be kept **before** erasing.

Do not type patients' names into reason or note boxes: erasing does not search inside notes.

## If the subscription ends

All hospital screens close until you renew. Nothing is deleted, and everything returns after payment. Renew before the last day: a closed system also closes patient records to your doctors. Keep a paper routine for that and for internet failure.

## When something does not work

| You see | It means |
|---|---|
| "You do not have permission" | the role does not include this. Change it in Team |
| "booked with a different doctor" | the doctor's login is not linked, or it is another doctor's patient |
| "subscription is not active" | renew the plan |
| "Hospital not found" | the login is not in this hospital's team |
| "taken a moment ago" | someone else just used that bed. Refresh |
| "Too many requests" | wait a minute |

Help: info@scan2plate.com, +91 9142579601. Send the time and the message on the screen. **Never send patient details or passwords.**

## What it does not do

Insurance claims, ABDM/ABHA, SMS or WhatsApp messages, online booking by patients, a patient login, uploaded files, payroll, drug interaction checks or any medical advice. Keep using your present method for these.
