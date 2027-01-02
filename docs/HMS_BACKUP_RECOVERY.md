# HMS backup and recovery

Status: the automation exists in the repository; **nothing is switched on until the owner completes the one-time setup below, and the restore drill has not been run.** Until a restore has been rehearsed successfully, treat backups as unproven.

## What has to be protected

| Data | Where it lives | Notes |
|---|---|---|
| Patients, visits, consultations, prescriptions, bills, wards and beds, admissions, charges, payments, pharmacy, lab and imaging orders, nursing, emergency, theatre, staff, attendance | Firestore `hospitalData/{businessId}/…` | Closed to browsers; written only by the backend. Clinical. |
| Doctors, counters (UHID and receipt sequences), the business record and its subscription | Firestore `restaurants/{businessId}/…` | Counters matter: restoring an old counter could re-issue a UHID or receipt number. |
| Team memberships and roles | Firestore `memberships` | |
| Audit logs | Firestore `auditLogs` | Ids only, no patient details. |
| Uploaded documents | Not built yet | Will need their own backup once a storage choice is made. |

## 1. Scheduled export (built, needs setup)

`.github/workflows/backup-firestore.yml` runs a full `gcloud firestore export` every day at 02:10 IST and on demand. It covers the whole database, so new hospital collections added in later slices are included automatically. It waits for the export to finish and checks that the export's metadata file exists; a backup that was merely accepted is not counted.

One-time setup (only the owner can do this):
1. Create a private Cloud Storage bucket in an Indian region (for example `asia-south1`).
2. Give the service account behind `FIREBASE_SERVICE_ACCOUNT` the roles **Cloud Datastore Import Export Admin** and **Storage Admin** on that bucket. (This is the same secret that "Deploy Firestore rules" needs, and that workflow currently fails for lack of it.)
3. Repository variable `BACKUP_BUCKET` = the bucket name only.
4. Add a bucket lifecycle rule that deletes objects after your retention period.
5. Run the workflow once by hand and look in the bucket.

Until 2 and 3 are done, scheduled runs skip with a warning and a manual run fails with a message saying what is missing. After setup, a failed scheduled run emails everyone watching the repository.

## 2. Point-in-time recovery (recommended, not enabled by this repository)

Firestore can keep seven days of history so a bad write can be rolled back to any minute. It is a database setting, not code:

```bash
gcloud firestore databases update --database='(default)' --enable-pitr --project scan2serve-23bf6
gcloud firestore databases update --database='(default)' --delete-protection --project scan2serve-23bf6
```

It has a storage cost. Decide before real patients use the system. With the daily export alone, the most data you can lose is up to 24 hours; with point-in-time recovery it is close to none for the last seven days.

## 3. Restore drill (do this before go-live, then every quarter)

Never import over the live database to "test" it. Rehearse into a separate project or database:

1. Create a scratch Firebase project (or a named database in the same project).
2. `gcloud firestore import gs://<bucket>/firestore/<stamp> --project <scratch-project>` (the service account needs read access to the bucket).
3. Point a staging copy of the backend at the scratch project, sign in as the demo owner, and check that patients, an admission with its bill, a prescription and the counters are present.
4. Write down how long it took and who did it. That is your real recovery time.
5. Delete the scratch data.

Restoring the live database is the owner's decision, made with the situation in front of them: import into a new database first, compare, and only then switch the backend to it.

## 4. Things a restore must not get wrong

* **Erasure survives.** A patient's erasure is not undone by restoring an older backup. The audit log records every erasure by patient id; after any restore, re-apply the erasures that happened after the backup date. Backups themselves keep the erased patient until the bucket lifecycle expires them, which is why the retention period should be short and is stated in your privacy notice.
* **Counters.** After a restore, check that the UHID and receipt counters are at least as high as the highest number in use, or new receipts can repeat an old number.
* **Subscriptions.** Payments verified by Razorpay after the backup date are missing from a restored database. Reconcile against the Razorpay dashboard.

## 5. Monitoring

`.github/workflows/uptime.yml` checks every 15 minutes that the backend is healthy with Firebase connected, that the hospital routes are deployed (401 without a login, never 404), and that the website answers. A failure emails the people watching the repository. It sends no patient data and no credentials. It does not watch Firestore quotas, slow responses or errors inside the app; add Render's own alerts and Google Cloud budget alerts for those.

## 6. If something goes wrong

1. Stop writes if data is being corrupted: set the business to a locked subscription state or take the backend offline in Render.
2. Note the time of the last known-good state.
3. Restore into a new database (section 3), compare, then decide.
4. Tell the affected hospital in writing what happened and what was lost. Under the DPDP Act a personal-data breach may have to be reported; take legal advice, this document does not give it.

## Not done

Document/file backups (no file storage yet), automatic restore tests, cross-region copies, encryption with your own key, a backup status screen inside the product.
