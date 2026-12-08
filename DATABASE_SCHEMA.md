# Database schema

Generated from `database/schema.src.js` by `tools/build-schema.js`. Do not edit by hand.

**81 sheets** in five kinds of spreadsheet file.

| File kind | Sheets | Meaning |
| --- | --- | --- |
| PLATFORM | 16 | One spreadsheet for the whole platform. Never reset. |
| CORE | 32 | One spreadsheet per organisation. |
| COMMS | 9 | One spreadsheet per organisation. |
| EXAM | 13 | One spreadsheet per examination. |
| ACTIVITY | 11 | One spreadsheet per examination. |

## Conventions

- Row 1 is the header; code reads columns by name, never by letter.
- Primary keys are prefixed random IDs (for example `STU-7K2M9QX4PL`). Row numbers are never identifiers.
- Operational sheets carry `created_at`, `created_by`, `updated_at`, `updated_by`, `row_version`, `status`. `row_version` gives optimistic locking.
- Log sheets are append-only and carry only `created_at`, `created_by`.
- Every sheet outside PLATFORM carries `org_id`; `Db.forOrg()` filters every read and stamps every write with the session organisation.
- Required columns are marked with a tick.

## PLATFORM file

One spreadsheet for the whole platform. Never reset.

### ORGANIZATIONS

Every organisation on the platform, with branding and the IDs of its own files and folders

Primary key: `org_id` (prefix `ORG`)

| Column | Type | Required |
| --- | --- | --- |
| org_id | string | ✓ |
| org_code | string | ✓ |
| preset_id | string |  |
| full_name | string | ✓ |
| full_name_te | string |  |
| full_name_hi | string |  |
| short_name | string | ✓ |
| subject_discipline | string |  |
| org_type | string |  |
| logo_file_id | string |  |
| primary_colour | string |  |
| secondary_colour | string |  |
| header_template | string |  |
| sender_name | string |  |
| reply_to | string |  |
| footer_text | string |  |
| school_scope | string |  |
| core_file_id | string |  |
| comms_file_id | string |  |
| drive_root_folder_id | string |  |
| drive_folders | json |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### ORG_PRESETS

Ready-made organisation choices shown at registration (editable data, never code)

Primary key: `preset_id` (prefix `PRE`)

| Column | Type | Required |
| --- | --- | --- |
| preset_id | string | ✓ |
| display_name | string | ✓ |
| display_name_te | string |  |
| display_name_hi | string |  |
| suggested_short_name | string |  |
| subject_discipline | string |  |
| org_type | string |  |
| sort_order | number |  |
| is_other_option | boolean |  |
| active | boolean |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### ORG_REGISTRATION_REQUESTS

Organisation registration requests waiting for platform administrator approval

Primary key: `request_id` (prefix `ORQ`)

| Column | Type | Required |
| --- | --- | --- |
| request_id | string | ✓ |
| preset_id | string |  |
| full_name | string | ✓ |
| full_name_te | string |  |
| full_name_hi | string |  |
| short_name | string | ✓ |
| subject_discipline | string |  |
| org_type | string |  |
| logo_file_id | string |  |
| contact_name | string | ✓ |
| contact_email | string | ✓ |
| contact_mobile | string |  |
| duplicate_matches | json |  |
| state | string |  |
| decided_by | string |  |
| decided_at | datetime |  |
| decision_reason | string |  |
| org_id | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### PROVISIONING_STEPS

Checklist of automatic setup steps for each new organisation, so a half-finished setup resumes

Primary key: `step_id` (prefix `PRV`)

| Column | Type | Required |
| --- | --- | --- |
| step_id | string | ✓ |
| org_id | string | ✓ |
| step_code | string | ✓ |
| state | string |  |
| resource_id | string |  |
| attempted_at | datetime |  |
| error | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### PLATFORM_USERS

Platform administrators (above all organisations)

Primary key: `user_id` (prefix `PUS`)

| Column | Type | Required |
| --- | --- | --- |
| user_id | string | ✓ |
| name | string | ✓ |
| email | string | ✓ |
| mobile | string |  |
| password_hash | string |  |
| salt | string |  |
| failed_logins | number |  |
| locked_until | datetime |  |
| otp_required | boolean |  |
| last_login_at | datetime |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### ROLES

Role definitions (seeded from database/seed/roles.json)

Primary key: `role_id` (prefix `ROL`)

| Column | Type | Required |
| --- | --- | --- |
| role_id | string | ✓ |
| role_code | string | ✓ |
| role_name | string | ✓ |
| scope_level | string | ✓ |
| is_system | boolean |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### PERMISSIONS

Which role holds which permission code (the role-permission matrix as data)

Primary key: `permission_id` (prefix `PRM`)

| Column | Type | Required |
| --- | --- | --- |
| permission_id | string | ✓ |
| role_code | string | ✓ |
| permission_code | string | ✓ |
| allowed | boolean |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### DISTRICTS

Master list of districts, shared by all organisations

Primary key: `district_id` (prefix `DST`)

| Column | Type | Required |
| --- | --- | --- |
| district_id | string | ✓ |
| district_code | string | ✓ |
| district_name | string | ✓ |
| district_name_te | string |  |
| district_name_hi | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### MANDALS

Master list of mandals, shared by all organisations

Primary key: `mandal_id` (prefix `MDL`)

| Column | Type | Required |
| --- | --- | --- |
| mandal_id | string | ✓ |
| district_id | string | ✓ |
| mandal_code | string |  |
| mandal_name | string | ✓ |
| mandal_name_te | string |  |
| mandal_name_hi | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### SCHOOLS

Master list of schools with UDISE codes, shared by all organisations

Primary key: `school_id` (prefix `SCH`)

| Column | Type | Required |
| --- | --- | --- |
| school_id | string | ✓ |
| district_id | string | ✓ |
| mandal_id | string | ✓ |
| udise_code | string |  |
| school_name | string | ✓ |
| school_name_te | string |  |
| management_type | string |  |
| address | string |  |
| pincode | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### ARCHIVES

Index of every verified archive (exam or organisation)

Primary key: `archive_id` (prefix `ARC`)

| Column | Type | Required |
| --- | --- | --- |
| archive_id | string | ✓ |
| org_id | string | ✓ |
| scope | string | ✓ |
| exam_id | string |  |
| folder_id | string |  |
| manifest_file_id | string |  |
| row_counts | json |  |
| checksums | json |  |
| verified | boolean |  |
| verified_at | datetime |  |
| reset_id | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### RESET_REQUESTS

Two-person reset requests; a reset runs only after a verified archive

Primary key: `reset_id` (prefix `RST`)

| Column | Type | Required |
| --- | --- | --- |
| reset_id | string | ✓ |
| org_id | string | ✓ |
| scope | string | ✓ |
| exam_id | string |  |
| archive_id | string | ✓ |
| requested_by | string | ✓ |
| requested_at | datetime |  |
| approved_by | string |  |
| approved_at | datetime |  |
| confirmation_text | string |  |
| executed_at | datetime |  |
| outcome | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### VERIFICATION_INDEX

Permanent public certificate index; survives every reset so QR codes keep working

Primary key: `token_hash`

| Column | Type | Required |
| --- | --- | --- |
| token_hash | string | ✓ |
| certificate_id | string | ✓ |
| certificate_no | string | ✓ |
| org_id | string | ✓ |
| student_name | string |  |
| exam_title | string |  |
| level | string |  |
| award_category | string |  |
| issuing_org_name | string |  |
| issue_status | string |  |
| archive_id | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### SYSTEM_SETTINGS

Platform settings: schema version, maintenance mode, feature flags

Primary key: `setting_key`

| Column | Type | Required |
| --- | --- | --- |
| setting_key | string | ✓ |
| value | string |  |
| value_type | string |  |
| description | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### JOB_RUNS

Every background or administrator-run job, with cursor and outcome (append-only)

Primary key: `job_run_id` (prefix `JOB`)

| Column | Type | Required |
| --- | --- | --- |
| job_run_id | string | ✓ |
| job_name | string | ✓ |
| org_id | string |  |
| trigger_type | string |  |
| started_at | datetime |  |
| ended_at | datetime |  |
| items_processed | number |  |
| cursor | string |  |
| outcome | string |  |
| error | string |  |
| runtime_ms | number |  |
| created_at | datetime |  |
| created_by | string |  |

### PLATFORM_AUDIT_LOGS

Audit trail of platform-level actions (organisations, archives, resets, logins of platform admins) (append-only)

Primary key: `audit_id` (prefix `AUD`)

| Column | Type | Required |
| --- | --- | --- |
| audit_id | string | ✓ |
| at | datetime |  |
| user_id | string |  |
| user_type | string |  |
| action | string | ✓ |
| entity | string |  |
| entity_id | string |  |
| org_id | string |  |
| request_id | string |  |
| result | string |  |
| detail | json |  |
| created_at | datetime |  |
| created_by | string |  |

## CORE file

One spreadsheet per organisation.

### CONFIG

Organisation settings (late-start rule, export limits, branding overrides)

Primary key: `config_key` · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| config_key | string | ✓ |
| org_id | string | ✓ |
| value | string |  |
| value_type | string |  |
| description | string |  |
| editable_by_role | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### USERS

Staff users of this organisation (administrators, coordinators, teachers, evaluators)

Primary key: `user_id` (prefix `USR`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| user_id | string | ✓ |
| org_id | string | ✓ |
| name | string | ✓ |
| email | string | ✓ |
| mobile | string |  |
| password_hash | string |  |
| salt | string |  |
| failed_logins | number |  |
| locked_until | datetime |  |
| otp_required | boolean |  |
| last_login_at | datetime |  |
| activation_token_hash | string |  |
| activation_expires_at | datetime |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### USER_ROLES

Role assignments with scope (one user can hold several)

Primary key: `assignment_id` (prefix `URA`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| assignment_id | string | ✓ |
| org_id | string | ✓ |
| user_id | string | ✓ |
| role_code | string | ✓ |
| exam_id | string |  |
| district_id | string |  |
| mandal_id | string |  |
| school_id | string |  |
| valid_from | datetime |  |
| valid_to | datetime |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### TEACHERS

Teachers, including guide teachers

Primary key: `teacher_id` (prefix `TCH`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| teacher_id | string | ✓ |
| org_id | string | ✓ |
| user_id | string |  |
| name | string | ✓ |
| employee_id | string |  |
| school_id | string |  |
| district_id | string |  |
| mandal_id | string |  |
| mobile | string |  |
| email | string |  |
| subject | string |  |
| is_guide_teacher | boolean |  |
| mobile_verified | boolean |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### STUDENTS

Students registered by this organisation

Primary key: `student_id` (prefix `STU`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| student_id | string | ✓ |
| org_id | string | ✓ |
| registration_number | string | ✓ |
| name | string | ✓ |
| name_te | string |  |
| name_hi | string |  |
| gender | string |  |
| class | string | ✓ |
| date_of_birth | string |  |
| school_id | string | ✓ |
| mandal_id | string |  |
| district_id | string |  |
| guide_teacher_id | string |  |
| eligibility_status | string |  |
| duplicate_check_hash | string |  |
| verified_by | string |  |
| verified_at | datetime |  |
| verification_remarks | string |  |
| source | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### STUDENT_CREDENTIALS

Student PIN hashes and lockout state (never sent to any browser)

Primary key: `student_id` · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| student_id | string | ✓ |
| org_id | string | ✓ |
| registration_number | string | ✓ |
| pin_hash | string |  |
| salt | string |  |
| pin_issued_at | datetime |  |
| must_change | boolean |  |
| failed_logins | number |  |
| locked_until | datetime |  |
| last_login_at | datetime |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### STUDENT_CONTACTS

Student, parent and guardian contacts

Primary key: `contact_id` (prefix `CON`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| contact_id | string | ✓ |
| org_id | string | ✓ |
| student_id | string | ✓ |
| contact_type | string | ✓ |
| name | string |  |
| relationship | string |  |
| mobile | string |  |
| email | string |  |
| verified | boolean |  |
| verified_at | datetime |  |
| consent_recorded | boolean |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### COMMUNICATION_PREFERENCES

Preferred channel and group association per student

Primary key: `student_id` · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| student_id | string | ✓ |
| org_id | string | ✓ |
| preferred_channel | string |  |
| email_permission | boolean |  |
| notification_level | string |  |
| whatslink_group_id | string |  |
| guardian_policy | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### EXAMINATIONS

Examinations of this organisation (mock tests and talent tests)

Primary key: `exam_id` (prefix `EXM`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| exam_id | string | ✓ |
| org_id | string | ✓ |
| exam_code | string | ✓ |
| series_id | string |  |
| exam_kind | string |  |
| academic_year | string |  |
| title_generated | string |  |
| title_custom | string |  |
| title_final | string |  |
| title_te | string |  |
| title_hi | string |  |
| title_locked_at | datetime |  |
| title_locked_by | string |  |
| subject | string |  |
| classes | string |  |
| mode | string |  |
| workflow_template_id | string |  |
| security_level | string |  |
| exam_file_id | string |  |
| activity_file_id | string |  |
| drive_folder_id | string |  |
| instructions_html | string |  |
| show_score_after_submit | boolean |  |
| published_at | datetime |  |
| published_by | string |  |
| results_run_id | string |  |
| results_published_at | datetime |  |
| results_published_by | string |  |
| sheets_released_at | datetime |  |
| interview_config | json |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### EXAM_DISTRICTS

Districts activated for an examination

Primary key: `exam_district_id` (prefix `EXD`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| exam_district_id | string | ✓ |
| org_id | string | ✓ |
| exam_id | string | ✓ |
| district_id | string | ✓ |
| activated_by | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### EXAMINATION_STAGES

Configurable workflow stages of each examination

Primary key: `stage_id` (prefix `STG`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| stage_id | string | ✓ |
| org_id | string | ✓ |
| exam_id | string | ✓ |
| stage_type | string |  |
| stage_order | number |  |
| scope_level | string |  |
| enabled | boolean |  |
| entry_rule | json |  |
| exit_rule | json |  |
| post_actions | json |  |
| opens_at | datetime |  |
| closes_at | datetime |  |
| duration_min | number |  |
| state | string |  |
| title | string |  |
| prepared_at | datetime |  |
| prepared_count | number |  |
| closed_at | datetime |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### STAGE_PAPERS

Which question paper each class sits in a stage, and the frozen copy students receive

Primary key: `stage_paper_id` (prefix `SPP`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| stage_paper_id | string | ✓ |
| org_id | string | ✓ |
| exam_id | string | ✓ |
| stage_id | string | ✓ |
| class | string | ✓ |
| paper_id | string | ✓ |
| question_count | number |  |
| package_file_id | string |  |
| package_checksum | string |  |
| frozen_at | datetime |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### EXAM_CONTROLS

Live ON/OFF switches: new student entry and running sessions, per stage and scope

Primary key: `control_id` (prefix `CTL`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| control_id | string | ✓ |
| org_id | string | ✓ |
| exam_id | string | ✓ |
| stage_id | string | ✓ |
| scope_level | string | ✓ |
| scope_id | string |  |
| entry_state | string |  |
| session_state | string |  |
| late_start_rule | string |  |
| latest_finish_at | datetime |  |
| paused_at | datetime |  |
| changed_by | string |  |
| changed_at | datetime |  |
| pause_log | json |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### EXAM_CONTROL_LOG

Every switch change with reason and number of affected students (append-only)

Primary key: `control_log_id` (prefix `CLG`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| control_log_id | string | ✓ |
| org_id | string | ✓ |
| control_id | string | ✓ |
| change | string |  |
| from_state | string |  |
| to_state | string |  |
| reason | string |  |
| affected_count | number |  |
| second_approver | string |  |
| created_at | datetime |  |
| created_by | string |  |

### REGISTRATIONS

Student registrations for an examination stage

Primary key: `registration_id` (prefix `REG`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| registration_id | string | ✓ |
| org_id | string | ✓ |
| exam_id | string | ✓ |
| stage_id | string |  |
| student_id | string | ✓ |
| district_id | string |  |
| mandal_id | string |  |
| school_id | string |  |
| verified_by | string |  |
| verified_at | datetime |  |
| eligibility | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### QUESTION_BANK

Organisation question bank, including questions cut from uploaded PDFs

Primary key: `question_id` (prefix `QUE`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| question_id | string | ✓ |
| org_id | string | ✓ |
| subject | string |  |
| class | string |  |
| chapter | string |  |
| topic | string |  |
| difficulty | string |  |
| question_type | string |  |
| stem_html | string |  |
| image_file_id | string |  |
| source_paper_id | string |  |
| marks | number |  |
| negative_marks | number |  |
| language | string |  |
| version | number |  |
| expected_time_sec | number |  |
| observed_median_sec | number |  |
| observed_p25_sec | number |  |
| observed_p75_sec | number |  |
| observed_sample | number |  |
| difficulty_index | number |  |
| discrimination_index | number |  |
| options_count | number |  |
| answer_format | string |  |
| source_page | number |  |
| source_box | json |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### QUESTION_OPTIONS

Answer options of each question

Primary key: `option_id` (prefix `OPT`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| option_id | string | ✓ |
| org_id | string | ✓ |
| question_id | string | ✓ |
| option_label | string | ✓ |
| option_html | string |  |
| image_file_id | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### ANSWER_KEYS

Correct answers and explanations (never sent to a browser before results)

Primary key: `question_id` · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| question_id | string | ✓ |
| org_id | string | ✓ |
| correct_option_labels | string |  |
| numeric_answer | number |  |
| tolerance | number |  |
| explanation_html | string |  |
| explanation_image_file_id | string |  |
| key_set_by | string |  |
| key_set_at | datetime |  |
| confirmed_by | string |  |
| confirmed_at | datetime |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### QUESTION_PAPERS

Uploaded question papers and their metadata

Primary key: `paper_id` (prefix `PAP`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| paper_id | string | ✓ |
| org_id | string | ✓ |
| exam_id | string |  |
| stage_id | string |  |
| class | string |  |
| subject | string |  |
| district_scope | string |  |
| title | string |  |
| max_marks | number |  |
| total_questions | number |  |
| duration_min | number |  |
| language | string |  |
| paper_version | number |  |
| instructions_html | string |  |
| file_id | string |  |
| delivery_mode | string |  |
| original_file_id | string |  |
| pdf_file_id | string |  |
| file_name | string |  |
| mime_type | string |  |
| size_bytes | number |  |
| checksum | string |  |
| version_group_id | string |  |
| supersedes_paper_id | string |  |
| cut_state | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### PAPER_QUESTIONS

Ordered list of questions in a question paper (including questions cut from an uploaded PDF)

Primary key: `paper_question_id` (prefix `PQN`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| paper_question_id | string | ✓ |
| org_id | string | ✓ |
| paper_id | string | ✓ |
| question_id | string | ✓ |
| question_no | number |  |
| section | string |  |
| marks | number |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### CERTIFICATE_TEMPLATES

Google Slides certificate designs

Primary key: `template_id` (prefix `CTP`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| template_id | string | ✓ |
| org_id | string | ✓ |
| name | string | ✓ |
| certificate_type | string |  |
| level | string |  |
| slides_template_file_id | string |  |
| field_map | json |  |
| version | number |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### SIGNATURE_AUTHORITIES

Signatories, their images and the certificate levels they sign

Primary key: `signatory_id` (prefix `SIG`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| signatory_id | string | ✓ |
| org_id | string | ✓ |
| name | string | ✓ |
| designation | string |  |
| organisation | string |  |
| signature_file_id | string |  |
| applicable_levels | string |  |
| display_order | number |  |
| authorised | boolean |  |
| valid_from | datetime |  |
| valid_to | datetime |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### CERTIFICATE_REGISTRY

Every certificate ever issued; never overwritten

Primary key: `certificate_id` (prefix `CER`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| certificate_id | string | ✓ |
| org_id | string | ✓ |
| certificate_no | string |  |
| student_id | string | ✓ |
| exam_id | string | ✓ |
| stage_id | string |  |
| level | string |  |
| certificate_type | string |  |
| award_category | string |  |
| template_id | string |  |
| template_version | number |  |
| signatory_ids | string |  |
| pdf_file_id | string |  |
| issue_status | string |  |
| supersedes_id | string |  |
| issued_at | datetime |  |
| batch_id | string |  |
| attempt_id | string |  |
| selection_id | string |  |
| class | string |  |
| district_id | string |  |
| mandal_id | string |  |
| school_id | string |  |
| token_hash | string |  |
| approved_by | string |  |
| approved_at | datetime |  |
| status_reason | string |  |
| render_error | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### CERTIFICATE_APPROVALS

Approval decisions for certificate batches

Primary key: `approval_id` (prefix `CAP`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| approval_id | string | ✓ |
| org_id | string | ✓ |
| batch_id | string |  |
| certificate_ids | json |  |
| requested_by | string |  |
| approved_by | string |  |
| decision | string |  |
| decided_at | datetime |  |
| remarks | string |  |
| exam_id | string |  |
| summary | json |  |
| district_id | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### CERTIFICATE_VERIFICATION_LOGS

Every public verification check (append-only)

Primary key: `log_id` (prefix `CVL`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| log_id | string | ✓ |
| org_id | string | ✓ |
| certificate_id | string |  |
| result | string |  |
| checked_at | datetime |  |
| created_at | datetime |  |
| created_by | string |  |

### INTERVIEW_PANELS

Interview panels

Primary key: `panel_id` (prefix `IPN`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| panel_id | string | ✓ |
| org_id | string | ✓ |
| exam_id | string | ✓ |
| stage_id | string |  |
| panel_name | string |  |
| member_user_ids | string |  |
| criteria | json |  |
| venue_or_link | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### INTERVIEW_SCHEDULES

Interview slots

Primary key: `schedule_id` (prefix `ISC`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| schedule_id | string | ✓ |
| org_id | string | ✓ |
| panel_id | string | ✓ |
| student_id | string | ✓ |
| slot_start | datetime |  |
| slot_end | datetime |  |
| venue_or_link | string |  |
| exam_id | string |  |
| attempt_id | string |  |
| state | string |  |
| seq | number |  |
| class | string |  |
| district_id | string |  |
| school_id | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### INTERVIEW_EVALUATIONS

Marks and remarks from each evaluator

Primary key: `evaluation_id` (prefix `IEV`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| evaluation_id | string | ✓ |
| org_id | string | ✓ |
| schedule_id | string | ✓ |
| evaluator_user_id | string | ✓ |
| criterion_scores | json |  |
| total | number |  |
| remarks | string |  |
| recommendation | string |  |
| submitted_at | datetime |  |
| student_id | string |  |
| panel_id | string |  |
| exam_id | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### SERIES_PROGRESS

One row per student per test in an exam series (mocks then talent test)

Primary key: `progress_id` (prefix `SPR`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| progress_id | string | ✓ |
| org_id | string | ✓ |
| series_id | string | ✓ |
| exam_id | string | ✓ |
| student_id | string | ✓ |
| score | number |  |
| accuracy | number |  |
| avg_pacing | number |  |
| right_to_wrong | number |  |
| topic_scores | json |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### FILE_REGISTRY

Every Drive file the organisation holds, with its access class

Primary key: `file_id` (prefix `FIL`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| file_id | string | ✓ |
| org_id | string | ✓ |
| drive_file_id | string | ✓ |
| purpose | string |  |
| owner_module | string |  |
| exam_id | string |  |
| district_id | string |  |
| mime_type | string |  |
| size_bytes | number |  |
| checksum | string |  |
| version | number |  |
| access_class | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### NOTIFICATIONS

In-app notices

Primary key: `notice_id` (prefix `NTC`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| notice_id | string | ✓ |
| org_id | string | ✓ |
| audience_scope | json |  |
| title | string |  |
| body | string |  |
| publish_from | datetime |  |
| publish_to | datetime |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### AUDIT_LOGS

Audit trail of every write, permission denial and login in this organisation (append-only)

Primary key: `audit_id` (prefix `AUD`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| audit_id | string | ✓ |
| org_id | string | ✓ |
| at | datetime |  |
| user_id | string |  |
| user_type | string |  |
| role | string |  |
| action | string | ✓ |
| entity | string |  |
| entity_id | string |  |
| scope | json |  |
| request_id | string |  |
| result | string |  |
| detail | json |  |
| created_at | datetime |  |
| created_by | string |  |

## COMMS file

One spreadsheet per organisation.

### NOTIFICATION_TEMPLATES

Email and message templates (English, Telugu, Hindi)

Primary key: `template_id` (prefix `NTP`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| template_id | string | ✓ |
| org_id | string | ✓ |
| name | string | ✓ |
| category | string |  |
| channel | string |  |
| language | string |  |
| subject | string |  |
| body_html | string |  |
| body_text | string |  |
| placeholders | string |  |
| attachment_rule | string |  |
| version | number |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### NOTIFICATION_BATCHES

Bulk communication batches and their state

Primary key: `batch_id` (prefix `NBT`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| batch_id | string | ✓ |
| org_id | string | ✓ |
| category | string |  |
| channel | string |  |
| filter | json |  |
| recipient_count | number |  |
| valid_count | number |  |
| invalid_count | number |  |
| confirmed_by | string |  |
| confirmed_at | datetime |  |
| state | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### EMAIL_QUEUE

Queued emails with dedupe keys

Primary key: `queue_id` (prefix `EMQ`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| queue_id | string | ✓ |
| org_id | string | ✓ |
| batch_id | string |  |
| notification_id | string |  |
| to_email | string | ✓ |
| dedupe_key | string | ✓ |
| priority | number |  |
| not_before | datetime |  |
| attempts | number |  |
| state | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### NOTIFICATION_LOGS

Every notification attempt and its status

Primary key: `notification_id` (prefix `NLG`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| notification_id | string | ✓ |
| org_id | string | ✓ |
| student_id | string |  |
| exam_id | string |  |
| stage_id | string |  |
| certificate_id | string |  |
| category | string |  |
| channel | string |  |
| recipient_ref | string |  |
| template_id | string |  |
| template_version | number |  |
| subject | string |  |
| message_ref | string |  |
| attachment_ref | string |  |
| initiated_by | string |  |
| sending_status | string |  |
| delivery_status | string |  |
| provider_response | string |  |
| retry_count | number |  |
| error_message | string |  |
| last_attempt_at | datetime |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### EMAIL_FAILURES

Failed emails and their resolution (append-only)

Primary key: `failure_id` (prefix `EMF`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| failure_id | string | ✓ |
| org_id | string | ✓ |
| notification_id | string |  |
| to_email | string |  |
| error_code | string |  |
| error_message | string |  |
| resolution | string |  |
| created_at | datetime |  |
| created_by | string |  |

### WHATSLINK_GROUPS

Configured Whatslink / WhatsApp groups

Primary key: `group_id` (prefix `WGR`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| group_id | string | ✓ |
| org_id | string | ✓ |
| group_name | string | ✓ |
| group_link | string |  |
| exam_id | string |  |
| level | string |  |
| district_id | string |  |
| mandal_id | string |  |
| school_id | string |  |
| purpose | string |  |
| owner_user_id | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### WHATSLINK_COMMUNICATION_LOGS

Group messages prepared and shared by administrators (append-only)

Primary key: `wl_log_id` (prefix `WLG`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| wl_log_id | string | ✓ |
| org_id | string | ✓ |
| group_id | string |  |
| notification_id | string |  |
| message_text_ref | string |  |
| prepared_by | string |  |
| prepared_at | datetime |  |
| shared_by | string |  |
| shared_at | datetime |  |
| method | string |  |
| api_response | string |  |
| created_at | datetime |  |
| created_by | string |  |

### COMMUNICATION_SETTINGS

Sender name, reply-to, batch size, reserves

Primary key: `setting_key` · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| setting_key | string | ✓ |
| org_id | string | ✓ |
| value | string |  |
| description | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### DOMAIN_EVENTS

Outbox of events between modules (results published, certificate issued, ...)

Primary key: `domain_event_id` (prefix `EVT`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| domain_event_id | string | ✓ |
| org_id | string | ✓ |
| event_type | string | ✓ |
| aggregate_id | string |  |
| payload | json |  |
| produced_by | string |  |
| consumed_by | json |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

## EXAM file

One spreadsheet per examination.

### EXAM_QUESTION_MAPPING

Which questions make up each paper and stage

Primary key: `mapping_id` (prefix `MAP`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| mapping_id | string | ✓ |
| org_id | string | ✓ |
| exam_id | string | ✓ |
| stage_id | string |  |
| paper_id | string |  |
| question_id | string | ✓ |
| question_no | number |  |
| section | string |  |
| marks_override | number |  |
| shuffle_group | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### EXAM_ATTEMPTS

One row per student attempt, with the server-side deadline

Primary key: `attempt_id` (prefix `ATT`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| attempt_id | string | ✓ |
| org_id | string | ✓ |
| exam_id | string | ✓ |
| stage_id | string |  |
| student_id | string | ✓ |
| paper_id | string |  |
| district_id | string |  |
| mandal_id | string |  |
| school_id | string |  |
| started_at | datetime |  |
| deadline_at | datetime |  |
| submitted_at | datetime |  |
| submit_type | string |  |
| paused_ms_total | number |  |
| session_count | number |  |
| shuffle_seed | string |  |
| response_block_start | number |  |
| state | string |  |
| class | string |  |
| stage_paper_id | string |  |
| question_count | number |  |
| answered_count | number |  |
| last_saved_at | datetime |  |
| browser | string |  |
| result_summary | json |  |
| session_key_hash | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### STUDENT_RESPONSES

Latest answer per student per question (separate from activity)

Primary key: `response_id` · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| response_id | string | ✓ |
| org_id | string | ✓ |
| attempt_id | string | ✓ |
| student_id | string | ✓ |
| exam_id | string | ✓ |
| stage_id | string |  |
| question_id | string | ✓ |
| latest_answer | string |  |
| answer_status | string |  |
| marked_for_review | boolean |  |
| first_answered_at | datetime |  |
| last_updated_at | datetime |  |
| response_version | number |  |
| is_final | boolean |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### RESPONSE_HISTORY

Every saved answer version (append-only) (append-only)

Primary key: `history_id` (prefix `RHS`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| history_id | string | ✓ |
| org_id | string | ✓ |
| response_id | string | ✓ |
| attempt_id | string | ✓ |
| question_id | string | ✓ |
| answer | string |  |
| response_version | number |  |
| saved_at | datetime |  |
| client_seq | number |  |
| created_at | datetime |  |
| created_by | string |  |

### RESULTS

Scores per attempt, traceable to a computation run

Primary key: `result_id` (prefix `RES`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| result_id | string | ✓ |
| org_id | string | ✓ |
| attempt_id | string | ✓ |
| student_id | string | ✓ |
| exam_id | string | ✓ |
| stage_id | string |  |
| correct | number |  |
| incorrect | number |  |
| unanswered | number |  |
| raw_score | number |  |
| negative | number |  |
| final_score | number |  |
| percentage | number |  |
| topic_scores | json |  |
| computation_run_id | string |  |
| state | string |  |
| class | string |  |
| district_id | string |  |
| mandal_id | string |  |
| school_id | string |  |
| max_score | number |  |
| section_scores | json |  |
| active_ms | number |  |
| submitted_at | datetime |  |
| stage_paper_id | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### RANKING_RUNS

Every ranking run with its rules and checksum

Primary key: `run_id` (prefix `RUN`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| run_id | string | ✓ |
| org_id | string | ✓ |
| exam_id | string | ✓ |
| stage_id | string |  |
| rule_set | json |  |
| started_by | string |  |
| started_at | datetime |  |
| row_count | number |  |
| checksum | string |  |
| is_current | boolean |  |
| state | string |  |
| provisional | boolean |  |
| approved_by | string |  |
| approved_at | datetime |  |
| published_by | string |  |
| published_at | datetime |  |
| attempt_total | number |  |
| computed_count | number |  |
| notes | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### RANKINGS

Ranks per scope level for each run

Primary key: `ranking_id` (prefix `RNK`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| ranking_id | string | ✓ |
| org_id | string | ✓ |
| run_id | string | ✓ |
| exam_id | string | ✓ |
| stage_id | string |  |
| student_id | string | ✓ |
| scope_level | string |  |
| scope_id | string |  |
| rank | number |  |
| tie_break_trace | string |  |
| attempt_id | string |  |
| class | string |  |
| final_score | number |  |
| percentage | number |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### SHORTLIST

Candidates shortlisted for the next stage

Primary key: `shortlist_id` (prefix `SHL`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| shortlist_id | string | ✓ |
| org_id | string | ✓ |
| exam_id | string | ✓ |
| stage_id | string |  |
| student_id | string | ✓ |
| source_run_id | string |  |
| rule_applied | string |  |
| is_additional | boolean |  |
| state | string |  |
| attempt_id | string |  |
| class | string |  |
| district_id | string |  |
| rank | number |  |
| final_score | number |  |
| percentage | number |  |
| target_stage_id | string |  |
| approved_by | string |  |
| approved_at | datetime |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### FINAL_SELECTION

Final selections and award categories

Primary key: `selection_id` (prefix `SEL`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| selection_id | string | ✓ |
| org_id | string | ✓ |
| exam_id | string | ✓ |
| student_id | string | ✓ |
| award_category | string |  |
| rank | number |  |
| approved_by | string |  |
| approved_at | datetime |  |
| class | string |  |
| state | string |  |
| source | string |  |
| level | string |  |
| scope_id | string |  |
| attempt_id | string |  |
| combined_score | number |  |
| written_pct | number |  |
| interview_pct | number |  |
| district_id | string |  |
| school_id | string |  |
| proposed_by | string |  |
| proposed_at | datetime |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### RESULT_HOLDS

Results withheld after suspected fraud: approved by one authorised administrator, with reasons and decision history

Primary key: `hold_id` (prefix `HLD`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| hold_id | string | ✓ |
| org_id | string | ✓ |
| exam_id | string | ✓ |
| stage_id | string |  |
| attempt_id | string | ✓ |
| student_id | string | ✓ |
| reason_category | string |  |
| integrity_flag_ids | string |  |
| evidence_file_ids | string |  |
| remarks | string |  |
| proposed_by | string |  |
| proposed_at | datetime |  |
| approved_by | string |  |
| approved_at | datetime |  |
| state | string |  |
| notified_at | datetime |  |
| review_period_days | number |  |
| explanation_file_ids | string |  |
| committee_recommendation | string |  |
| decided_by | string |  |
| decided_at | datetime |  |
| decision_remarks | string |  |
| explanation_text | string |  |
| explained_at | datetime |  |
| district_id | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### RESPONSE_SHEETS

Per-student response sheets with explanations, held until released

Primary key: `response_sheet_id` (prefix `RSH`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| response_sheet_id | string | ✓ |
| org_id | string | ✓ |
| attempt_id | string | ✓ |
| student_id | string | ✓ |
| pdf_file_id | string |  |
| includes_explanations | boolean |  |
| release_rule | string |  |
| release_state | string |  |
| released_at | datetime |  |
| notification_id | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### QUESTION_TIME_STATS

Expected and observed time per question for this test

Primary key: `stat_id` (prefix `QTS`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| stat_id | string | ✓ |
| org_id | string | ✓ |
| exam_id | string | ✓ |
| question_id | string | ✓ |
| expected_time_sec | number |  |
| observed_median_sec | number |  |
| observed_p25_sec | number |  |
| observed_p75_sec | number |  |
| sample | number |  |
| difficulty_index | number |  |
| discrimination_index | number |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### ATTEMPT_ADJUSTMENTS

Time extensions, reopenings and pause credits per attempt (append-only)

Primary key: `adjustment_id` (prefix `ADJ`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| adjustment_id | string | ✓ |
| org_id | string | ✓ |
| attempt_id | string | ✓ |
| kind | string | ✓ |
| amount_ms | number |  |
| reason | string |  |
| approved_by | string |  |
| created_at | datetime |  |
| created_by | string |  |

## ACTIVITY file

One spreadsheet per examination.

### ACTIVITY_EVENTS

Raw exam-page events (idempotent by client event ID) (append-only)

Primary key: `event_id` · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| event_id | string | ✓ |
| org_id | string | ✓ |
| attempt_id | string | ✓ |
| student_id | string |  |
| exam_id | string |  |
| event_type | string | ✓ |
| question_id | string |  |
| client_ts | number |  |
| server_ts | datetime |  |
| client_seq | number |  |
| payload | json |  |
| created_at | datetime |  |
| created_by | string |  |

### QUESTION_TIMING_LOGS

Each visit to each question (append-only)

Primary key: `timing_id` (prefix `QTL`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| timing_id | string | ✓ |
| org_id | string | ✓ |
| attempt_id | string | ✓ |
| question_id | string | ✓ |
| visit_no | number |  |
| entered_at | datetime |  |
| left_at | datetime |  |
| active_ms | number |  |
| created_at | datetime |  |
| created_by | string |  |

### ANSWER_CHANGE_LOGS

Every change of answer (append-only)

Primary key: `change_id` (prefix `ACL`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| change_id | string | ✓ |
| org_id | string | ✓ |
| attempt_id | string | ✓ |
| question_id | string | ✓ |
| from_answer | string |  |
| to_answer | string |  |
| changed_at | datetime |  |
| ms_since_prev | number |  |
| created_at | datetime |  |
| created_by | string |  |

### NAVIGATION_LOGS

Moves between questions (append-only)

Primary key: `nav_id` (prefix `NAV`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| nav_id | string | ✓ |
| org_id | string | ✓ |
| attempt_id | string | ✓ |
| from_question | string |  |
| to_question | string |  |
| method | string |  |
| at | datetime |  |
| created_at | datetime |  |
| created_by | string |  |

### BROWSER_ACTIVITY_LOGS

Page hidden, focus lost, fullscreen exit, reload, split-screen (append-only)

Primary key: `browser_event_id` (prefix `BRW`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| browser_event_id | string | ✓ |
| org_id | string | ✓ |
| attempt_id | string | ✓ |
| kind | string |  |
| at | datetime |  |
| duration_ms | number |  |
| created_at | datetime |  |
| created_by | string |  |

### SESSION_LOGS

Sessions opened, closed, resumed or superseded (append-only)

Primary key: `session_log_id` (prefix `SSL`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| session_log_id | string | ✓ |
| org_id | string | ✓ |
| attempt_id | string | ✓ |
| session_no | number |  |
| opened_at | datetime |  |
| closed_at | datetime |  |
| user_agent_hash | string |  |
| resumed | boolean |  |
| created_at | datetime |  |
| created_by | string |  |

### NETWORK_ACTIVITY_LOGS

Offline and online periods and save retries (append-only)

Primary key: `net_event_id` (prefix `NET`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| net_event_id | string | ✓ |
| org_id | string | ✓ |
| attempt_id | string | ✓ |
| kind | string |  |
| at | datetime |  |
| duration_ms | number |  |
| queued_events | number |  |
| created_at | datetime |  |
| created_by | string |  |

### ACTIVITY_SUMMARY

Summary per attempt

Primary key: `attempt_id` · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| attempt_id | string | ✓ |
| org_id | string | ✓ |
| active_ms | number |  |
| inactive_ms | number |  |
| visits | number |  |
| revisits | number |  |
| answer_changes | number |  |
| hidden_count | number |  |
| blur_count | number |  |
| fullscreen_exits | number |  |
| network_drops | number |  |
| avg_response_ms | number |  |
| computed_at | datetime |  |
| exam_id | string |  |
| stage_id | string |  |
| student_id | string |  |
| district_id | string |  |
| mandal_id | string |  |
| school_id | string |  |
| class | string |  |
| total_ms | number |  |
| hidden_ms | number |  |
| offline_ms | number |  |
| copy_attempts | number |  |
| resize_count | number |  |
| sessions | number |  |
| answered | number |  |
| unanswered | number |  |
| rushed_count | number |  |
| longest_idle_ms | number |  |
| flag_count | number |  |
| max_severity | string |  |
| events_received | number |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### QUESTION_ATTEMPT_METRICS

One row per student per question: screen time, first and final answer time, changes, pacing

Primary key: `metric_id` (prefix `QAM`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| metric_id | string | ✓ |
| org_id | string | ✓ |
| attempt_id | string | ✓ |
| question_id | string | ✓ |
| visits | number |  |
| screen_time_ms | number |  |
| time_to_first_answer_ms | number |  |
| time_to_final_answer_ms | number |  |
| changes | number |  |
| change_path | string |  |
| option_select_counts | json |  |
| first_answer | string |  |
| final_answer | string |  |
| correct | boolean |  |
| expected_sec | number |  |
| pacing_ratio | number |  |
| pacing_category | string |  |
| question_no | number |  |
| stage_id | string |  |
| exam_id | string |  |
| class | string |  |
| school_id | string |  |
| final_answer_at | datetime |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### INTEGRITY_FLAGS

Indicators raised for human review (never automatic decisions)

Primary key: `flag_id` (prefix `FLG`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| flag_id | string | ✓ |
| org_id | string | ✓ |
| attempt_id | string | ✓ |
| exam_id | string |  |
| stage_id | string |  |
| district_id | string |  |
| indicator_code | string |  |
| severity | string |  |
| evidence | json |  |
| related_attempt_ids | string |  |
| rule_version | string |  |
| student_id | string |  |
| school_id | string |  |
| title | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |

### INTEGRITY_REVIEWS

Committee observations, recommendations and decisions

Primary key: `review_id` (prefix `IRV`) · organisation-scoped

| Column | Type | Required |
| --- | --- | --- |
| review_id | string | ✓ |
| org_id | string | ✓ |
| flag_id | string |  |
| attempt_id | string |  |
| reviewer_user_id | string |  |
| observation | string |  |
| document_file_ids | string |  |
| recommendation | string |  |
| decision | string |  |
| decided_by | string |  |
| decided_at | datetime |  |
| exam_id | string |  |
| created_at | datetime |  |
| created_by | string |  |
| updated_at | datetime |  |
| updated_by | string |  |
| row_version | number |  |
| status | string |  |
