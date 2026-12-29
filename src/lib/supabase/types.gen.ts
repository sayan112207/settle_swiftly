export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.15"
  }
  public: {
    Tables: {
      adjustment_notes: {
        Row: {
          approved_by: string | null
          booked_at: string | null
          books_ref: string | null
          cgst: number
          created_at: string
          created_by: string | null
          id: string
          igst: number
          invoice_id: string
          issued_on: string | null
          kind: string
          lines: Json
          note_date: string
          number: string
          offer_id: string | null
          org_id: string
          reason: string
          recipient_status: string
          rejection_kept: boolean
          reverses_id: string | null
          sent_at: string | null
          seq: number
          sgst: number
          source: string
          source_ref: string | null
          status: string
          supply: string
          taxable: number
          total: number
        }
        Insert: {
          approved_by?: string | null
          booked_at?: string | null
          books_ref?: string | null
          cgst?: number
          created_at?: string
          created_by?: string | null
          id?: string
          igst?: number
          invoice_id: string
          issued_on?: string | null
          kind: string
          lines: Json
          note_date: string
          number: string
          offer_id?: string | null
          org_id: string
          reason: string
          recipient_status?: string
          rejection_kept?: boolean
          reverses_id?: string | null
          sent_at?: string | null
          seq: number
          sgst?: number
          source?: string
          source_ref?: string | null
          status?: string
          supply: string
          taxable: number
          total: number
        }
        Update: {
          approved_by?: string | null
          booked_at?: string | null
          books_ref?: string | null
          cgst?: number
          created_at?: string
          created_by?: string | null
          id?: string
          igst?: number
          invoice_id?: string
          issued_on?: string | null
          kind?: string
          lines?: Json
          note_date?: string
          number?: string
          offer_id?: string | null
          org_id?: string
          reason?: string
          recipient_status?: string
          rejection_kept?: boolean
          reverses_id?: string | null
          sent_at?: string | null
          seq?: number
          sgst?: number
          source?: string
          source_ref?: string | null
          status?: string
          supply?: string
          taxable?: number
          total?: number
        }
        Relationships: []
      }
      account_cadence_steps: {
        Row: {
          account_id: string
          channel: string
          org_id: string
          recipients: string
          step_key: string
          tone: string
        }
        Insert: {
          account_id: string
          channel: string
          org_id: string
          recipients: string
          step_key: string
          tone: string
        }
        Update: {
          account_id?: string
          channel?: string
          org_id?: string
          recipients?: string
          step_key?: string
          tone?: string
        }
        Relationships: [
          {
            foreignKeyName: "account_cadence_steps_account_fk"
            columns: ["account_id", "org_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id", "org_id"]
          },
          {
            foreignKeyName: "account_cadence_steps_account_fk"
            columns: ["account_id", "org_id"]
            isOneToOne: false
            referencedRelation: "v_account_balances"
            referencedColumns: ["account_id", "org_id"]
          },
          {
            foreignKeyName: "account_cadence_steps_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      account_grade_overrides: {
        Row: {
          account_id: string
          created_at: string
          created_by: string | null
          grade: string
          id: string
          org_id: string
          reason: string
          removed_at: string | null
          until: string
        }
        Insert: {
          account_id: string
          created_at?: string
          created_by?: string | null
          grade: string
          id?: string
          org_id: string
          reason: string
          removed_at?: string | null
          until: string
        }
        Update: {
          account_id?: string
          created_at?: string
          created_by?: string | null
          grade?: string
          id?: string
          org_id?: string
          reason?: string
          removed_at?: string | null
          until?: string
        }
        Relationships: []
      }
      account_grades: {
        Row: {
          account_id: string
          broken_promises: number
          calculated_grade: string
          computed_at: string
          grade: string
          id: string
          invoices_counted: number
          oldest_overdue_days: number
          org_id: string
          run_month: string
          weighted_days_late: number
        }
        Insert: {
          account_id: string
          broken_promises: number
          calculated_grade: string
          computed_at?: string
          grade: string
          id?: string
          invoices_counted: number
          oldest_overdue_days: number
          org_id: string
          run_month: string
          weighted_days_late: number
        }
        Update: {
          account_id?: string
          broken_promises?: number
          calculated_grade?: string
          computed_at?: string
          grade?: string
          id?: string
          invoices_counted?: number
          oldest_overdue_days?: number
          org_id?: string
          run_month?: string
          weighted_days_late?: number
        }
        Relationships: []
      }
      accounts: {
        Row: {
          archived_at: string | null
          chase_mode: string
          created_at: string
          default_currency: string
          detail_version: string
          id: string
          is_msme: boolean
          ladder_version: string
          last_synced_at: string | null
          name: string
          name_normalized: string | null
          notes: string | null
          org_id: string
          owner_user_id: string | null
          p1_after_days: number
          p2_after_days: number
          pause_reason: string | null
          paused_at: string | null
          paused_until: string | null
          send_window_closes: string | null
          send_window_days: string[] | null
          send_window_mode: string
          send_window_opens: string | null
          stop_note: string | null
          stop_reason: string | null
          tds_rate: number | null
          tds_section: string
          term_days: number
          terms_preset: string
          updated_at: string
        }
        Insert: {
          archived_at?: string | null
          chase_mode?: string
          created_at?: string
          default_currency?: string
          detail_version?: string
          id?: string
          is_msme?: boolean
          ladder_version?: string
          last_synced_at?: string | null
          name: string
          name_normalized?: string | null
          notes?: string | null
          org_id: string
          owner_user_id?: string | null
          p1_after_days?: number
          p2_after_days?: number
          pause_reason?: string | null
          paused_at?: string | null
          paused_until?: string | null
          send_window_closes?: string | null
          send_window_days?: string[] | null
          send_window_mode?: string
          send_window_opens?: string | null
          stop_note?: string | null
          stop_reason?: string | null
          tds_rate?: number | null
          tds_section?: string
          term_days?: number
          terms_preset?: string
          updated_at?: string
        }
        Update: {
          archived_at?: string | null
          chase_mode?: string
          created_at?: string
          default_currency?: string
          detail_version?: string
          id?: string
          is_msme?: boolean
          ladder_version?: string
          last_synced_at?: string | null
          name?: string
          name_normalized?: string | null
          notes?: string | null
          org_id?: string
          owner_user_id?: string | null
          p1_after_days?: number
          p2_after_days?: number
          pause_reason?: string | null
          paused_at?: string | null
          paused_until?: string | null
          send_window_closes?: string | null
          send_window_days?: string[] | null
          send_window_mode?: string
          send_window_opens?: string | null
          stop_note?: string | null
          stop_reason?: string | null
          tds_rate?: number | null
          tds_section?: string
          term_days?: number
          terms_preset?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "accounts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      activity_log: {
        Row: {
          account_id: string
          actor_user_id: string | null
          contact_id: string | null
          detail: string
          id: string
          invoice_id: string | null
          kind: string
          link_href: string | null
          link_label: string | null
          occurred_at: string
          org_id: string
          title: string
          tone: string
        }
        Insert: {
          account_id: string
          actor_user_id?: string | null
          contact_id?: string | null
          detail?: string
          id?: string
          invoice_id?: string | null
          kind: string
          link_href?: string | null
          link_label?: string | null
          occurred_at?: string
          org_id: string
          title: string
          tone?: string
        }
        Update: {
          account_id?: string
          actor_user_id?: string | null
          contact_id?: string | null
          detail?: string
          id?: string
          invoice_id?: string | null
          kind?: string
          link_href?: string | null
          link_label?: string | null
          occurred_at?: string
          org_id?: string
          title?: string
          tone?: string
        }
        Relationships: [
          {
            foreignKeyName: "activity_log_account_fk"
            columns: ["account_id", "org_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id", "org_id"]
          },
          {
            foreignKeyName: "activity_log_account_fk"
            columns: ["account_id", "org_id"]
            isOneToOne: false
            referencedRelation: "v_account_balances"
            referencedColumns: ["account_id", "org_id"]
          },
          {
            foreignKeyName: "activity_log_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      advocate_invites: {
        Row: {
          advocate_id: string | null
          created_at: string
          email: string | null
          expires_at: string
          id: string
          note: string | null
          token_hash: string
          used_at: string | null
          used_by: string | null
        }
        Insert: {
          advocate_id?: string | null
          created_at?: string
          email?: string | null
          expires_at?: string
          id?: string
          note?: string | null
          token_hash: string
          used_at?: string | null
          used_by?: string | null
        }
        Update: {
          advocate_id?: string | null
          created_at?: string
          email?: string | null
          expires_at?: string
          id?: string
          note?: string | null
          token_hash?: string
          used_at?: string | null
          used_by?: string | null
        }
        Relationships: []
      }
      advocate_users: {
        Row: {
          advocate_id: string
          created_at: string
          user_id: string
        }
        Insert: {
          advocate_id: string
          created_at?: string
          user_id: string
        }
        Update: {
          advocate_id?: string
          created_at?: string
          user_id?: string
        }
        Relationships: []
      }
      advocates: {
        Row: {
          active: boolean
          created_at: string
          enrolment_number: string
          facts: string[]
          id: string
          jurisdiction: string
          languages: string[]
          location: string
          name: string
          note: string
          notice_fee: number
          practice: string
          responds_in_days: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          enrolment_number: string
          facts?: string[]
          id?: string
          jurisdiction: string
          languages: string[]
          location: string
          name: string
          note: string
          notice_fee: number
          practice: string
          responds_in_days: number
          updated_at?: string
        }
        Update: {
          active?: boolean
          created_at?: string
          enrolment_number?: string
          facts?: string[]
          id?: string
          jurisdiction?: string
          languages?: string[]
          location?: string
          name?: string
          note?: string
          notice_fee?: number
          practice?: string
          responds_in_days?: number
          updated_at?: string
        }
        Relationships: []
      }
      audit_log: {
        Row: {
          actor_id: string | null
          after: Json | null
          before: Json | null
          id: number
          occurred_at: string
          op: string
          org_id: string | null
          record_id: string | null
          table_name: string
        }
        Insert: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op: string
          org_id?: string | null
          record_id?: string | null
          table_name: string
        }
        Update: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op?: string
          org_id?: string | null
          record_id?: string | null
          table_name?: string
        }
        Relationships: []
      }
      audit_log_202607: {
        Row: {
          actor_id: string | null
          after: Json | null
          before: Json | null
          id: number
          occurred_at: string
          op: string
          org_id: string | null
          record_id: string | null
          table_name: string
        }
        Insert: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op: string
          org_id?: string | null
          record_id?: string | null
          table_name: string
        }
        Update: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op?: string
          org_id?: string | null
          record_id?: string | null
          table_name?: string
        }
        Relationships: []
      }
      audit_log_202608: {
        Row: {
          actor_id: string | null
          after: Json | null
          before: Json | null
          id: number
          occurred_at: string
          op: string
          org_id: string | null
          record_id: string | null
          table_name: string
        }
        Insert: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op: string
          org_id?: string | null
          record_id?: string | null
          table_name: string
        }
        Update: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op?: string
          org_id?: string | null
          record_id?: string | null
          table_name?: string
        }
        Relationships: []
      }
      audit_log_202609: {
        Row: {
          actor_id: string | null
          after: Json | null
          before: Json | null
          id: number
          occurred_at: string
          op: string
          org_id: string | null
          record_id: string | null
          table_name: string
        }
        Insert: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op: string
          org_id?: string | null
          record_id?: string | null
          table_name: string
        }
        Update: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op?: string
          org_id?: string | null
          record_id?: string | null
          table_name?: string
        }
        Relationships: []
      }
      audit_log_202610: {
        Row: {
          actor_id: string | null
          after: Json | null
          before: Json | null
          id: number
          occurred_at: string
          op: string
          org_id: string | null
          record_id: string | null
          table_name: string
        }
        Insert: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op: string
          org_id?: string | null
          record_id?: string | null
          table_name: string
        }
        Update: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op?: string
          org_id?: string | null
          record_id?: string | null
          table_name?: string
        }
        Relationships: []
      }
      audit_log_202611: {
        Row: {
          actor_id: string | null
          after: Json | null
          before: Json | null
          id: number
          occurred_at: string
          op: string
          org_id: string | null
          record_id: string | null
          table_name: string
        }
        Insert: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op: string
          org_id?: string | null
          record_id?: string | null
          table_name: string
        }
        Update: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op?: string
          org_id?: string | null
          record_id?: string | null
          table_name?: string
        }
        Relationships: []
      }
      audit_log_202612: {
        Row: {
          actor_id: string | null
          after: Json | null
          before: Json | null
          id: number
          occurred_at: string
          op: string
          org_id: string | null
          record_id: string | null
          table_name: string
        }
        Insert: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op: string
          org_id?: string | null
          record_id?: string | null
          table_name: string
        }
        Update: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op?: string
          org_id?: string | null
          record_id?: string | null
          table_name?: string
        }
        Relationships: []
      }
      audit_log_202701: {
        Row: {
          actor_id: string | null
          after: Json | null
          before: Json | null
          id: number
          occurred_at: string
          op: string
          org_id: string | null
          record_id: string | null
          table_name: string
        }
        Insert: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op: string
          org_id?: string | null
          record_id?: string | null
          table_name: string
        }
        Update: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op?: string
          org_id?: string | null
          record_id?: string | null
          table_name?: string
        }
        Relationships: []
      }
      audit_log_202702: {
        Row: {
          actor_id: string | null
          after: Json | null
          before: Json | null
          id: number
          occurred_at: string
          op: string
          org_id: string | null
          record_id: string | null
          table_name: string
        }
        Insert: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op: string
          org_id?: string | null
          record_id?: string | null
          table_name: string
        }
        Update: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op?: string
          org_id?: string | null
          record_id?: string | null
          table_name?: string
        }
        Relationships: []
      }
      audit_log_202703: {
        Row: {
          actor_id: string | null
          after: Json | null
          before: Json | null
          id: number
          occurred_at: string
          op: string
          org_id: string | null
          record_id: string | null
          table_name: string
        }
        Insert: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op: string
          org_id?: string | null
          record_id?: string | null
          table_name: string
        }
        Update: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op?: string
          org_id?: string | null
          record_id?: string | null
          table_name?: string
        }
        Relationships: []
      }
      audit_log_202704: {
        Row: {
          actor_id: string | null
          after: Json | null
          before: Json | null
          id: number
          occurred_at: string
          op: string
          org_id: string | null
          record_id: string | null
          table_name: string
        }
        Insert: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op: string
          org_id?: string | null
          record_id?: string | null
          table_name: string
        }
        Update: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op?: string
          org_id?: string | null
          record_id?: string | null
          table_name?: string
        }
        Relationships: []
      }
      audit_log_202705: {
        Row: {
          actor_id: string | null
          after: Json | null
          before: Json | null
          id: number
          occurred_at: string
          op: string
          org_id: string | null
          record_id: string | null
          table_name: string
        }
        Insert: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op: string
          org_id?: string | null
          record_id?: string | null
          table_name: string
        }
        Update: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op?: string
          org_id?: string | null
          record_id?: string | null
          table_name?: string
        }
        Relationships: []
      }
      audit_log_202706: {
        Row: {
          actor_id: string | null
          after: Json | null
          before: Json | null
          id: number
          occurred_at: string
          op: string
          org_id: string | null
          record_id: string | null
          table_name: string
        }
        Insert: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op: string
          org_id?: string | null
          record_id?: string | null
          table_name: string
        }
        Update: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op?: string
          org_id?: string | null
          record_id?: string | null
          table_name?: string
        }
        Relationships: []
      }
      audit_log_202707: {
        Row: {
          actor_id: string | null
          after: Json | null
          before: Json | null
          id: number
          occurred_at: string
          op: string
          org_id: string | null
          record_id: string | null
          table_name: string
        }
        Insert: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op: string
          org_id?: string | null
          record_id?: string | null
          table_name: string
        }
        Update: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op?: string
          org_id?: string | null
          record_id?: string | null
          table_name?: string
        }
        Relationships: []
      }
      audit_log_202708: {
        Row: {
          actor_id: string | null
          after: Json | null
          before: Json | null
          id: number
          occurred_at: string
          op: string
          org_id: string | null
          record_id: string | null
          table_name: string
        }
        Insert: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op: string
          org_id?: string | null
          record_id?: string | null
          table_name: string
        }
        Update: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op?: string
          org_id?: string | null
          record_id?: string | null
          table_name?: string
        }
        Relationships: []
      }
      audit_log_default: {
        Row: {
          actor_id: string | null
          after: Json | null
          before: Json | null
          id: number
          occurred_at: string
          op: string
          org_id: string | null
          record_id: string | null
          table_name: string
        }
        Insert: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op: string
          org_id?: string | null
          record_id?: string | null
          table_name: string
        }
        Update: {
          actor_id?: string | null
          after?: Json | null
          before?: Json | null
          id?: never
          occurred_at?: string
          op?: string
          org_id?: string | null
          record_id?: string | null
          table_name?: string
        }
        Relationships: []
      }
      chase_alerts: {
        Row: {
          account_id: string
          contact_id: string | null
          created_at: string
          id: string
          invoice_id: string | null
          kind: string
          org_id: string
          reason: string
          reminder_id: string | null
          resolution: string | null
          resolved_at: string | null
          resolved_by: string | null
          to_email: string | null
        }
        Insert: {
          account_id: string
          contact_id?: string | null
          created_at?: string
          id?: string
          invoice_id?: string | null
          kind: string
          org_id: string
          reason: string
          reminder_id?: string | null
          resolution?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          to_email?: string | null
        }
        Update: {
          account_id?: string
          contact_id?: string | null
          created_at?: string
          id?: string
          invoice_id?: string | null
          kind?: string
          org_id?: string
          reason?: string
          reminder_id?: string | null
          resolution?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          to_email?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "chase_alerts_account_fk"
            columns: ["account_id", "org_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id", "org_id"]
          },
          {
            foreignKeyName: "chase_alerts_account_fk"
            columns: ["account_id", "org_id"]
            isOneToOne: false
            referencedRelation: "v_account_balances"
            referencedColumns: ["account_id", "org_id"]
          },
          {
            foreignKeyName: "chase_alerts_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chase_alerts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chase_alerts_reminder_id_fkey"
            columns: ["reminder_id"]
            isOneToOne: false
            referencedRelation: "reminders"
            referencedColumns: ["id"]
          },
        ]
      }
      chase_requests: {
        Row: {
          id: string
          invoice_id: string
          org_id: string
          requested_at: string
          requested_by: string
        }
        Insert: {
          id?: string
          invoice_id: string
          org_id: string
          requested_at?: string
          requested_by: string
        }
        Update: {
          id?: string
          invoice_id?: string
          org_id?: string
          requested_at?: string
          requested_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "chase_requests_invoice_fk"
            columns: ["invoice_id", "org_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id", "org_id"]
          },
          {
            foreignKeyName: "chase_requests_invoice_fk"
            columns: ["invoice_id", "org_id"]
            isOneToOne: false
            referencedRelation: "v_invoice_aging"
            referencedColumns: ["invoice_id", "org_id"]
          },
          {
            foreignKeyName: "chase_requests_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      contacts: {
        Row: {
          account_id: string
          always_cc: boolean
          channel_email: boolean
          channel_sms: boolean
          channel_whatsapp: boolean
          created_at: string
          delivery_state: Database["public"]["Enums"]["delivery_state"]
          designation: string | null
          dnc_reason: string | null
          do_not_contact: boolean
          email: string | null
          id: string
          is_active: boolean
          language: string
          last_bounced_at: string | null
          last_contacted_at: string | null
          name: string
          org_id: string
          phone: string | null
          preferred_channel:
            | Database["public"]["Enums"]["contact_channel"]
            | null
          priority: Database["public"]["Enums"]["contact_priority"]
          sort_order: number
          updated_at: string
        }
        Insert: {
          account_id: string
          always_cc?: boolean
          channel_email?: boolean
          channel_sms?: boolean
          channel_whatsapp?: boolean
          created_at?: string
          delivery_state?: Database["public"]["Enums"]["delivery_state"]
          designation?: string | null
          dnc_reason?: string | null
          do_not_contact?: boolean
          email?: string | null
          id?: string
          is_active?: boolean
          language?: string
          last_bounced_at?: string | null
          last_contacted_at?: string | null
          name: string
          org_id: string
          phone?: string | null
          preferred_channel?:
            | Database["public"]["Enums"]["contact_channel"]
            | null
          priority?: Database["public"]["Enums"]["contact_priority"]
          sort_order?: number
          updated_at?: string
        }
        Update: {
          account_id?: string
          always_cc?: boolean
          channel_email?: boolean
          channel_sms?: boolean
          channel_whatsapp?: boolean
          created_at?: string
          delivery_state?: Database["public"]["Enums"]["delivery_state"]
          designation?: string | null
          dnc_reason?: string | null
          do_not_contact?: boolean
          email?: string | null
          id?: string
          is_active?: boolean
          language?: string
          last_bounced_at?: string | null
          last_contacted_at?: string | null
          name?: string
          org_id?: string
          phone?: string | null
          preferred_channel?:
            | Database["public"]["Enums"]["contact_channel"]
            | null
          priority?: Database["public"]["Enums"]["contact_priority"]
          sort_order?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "contacts_account_fk"
            columns: ["account_id", "org_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id", "org_id"]
          },
          {
            foreignKeyName: "contacts_account_fk"
            columns: ["account_id", "org_id"]
            isOneToOne: false
            referencedRelation: "v_account_balances"
            referencedColumns: ["account_id", "org_id"]
          },
          {
            foreignKeyName: "contacts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      email_callbacks: {
        Row: {
          dedupe_key: string
          event: string
          id: string
          occurred_at: string | null
          org_id: string | null
          payload: Json
          processed_at: string | null
          provider: string
          provider_event_id: string | null
          provider_message_id: string | null
          received_at: string
          send_id: string | null
          to_email: string | null
        }
        Insert: {
          dedupe_key: string
          event: string
          id?: string
          occurred_at?: string | null
          org_id?: string | null
          payload: Json
          processed_at?: string | null
          provider?: string
          provider_event_id?: string | null
          provider_message_id?: string | null
          received_at?: string
          send_id?: string | null
          to_email?: string | null
        }
        Update: {
          dedupe_key?: string
          event?: string
          id?: string
          occurred_at?: string | null
          org_id?: string | null
          payload?: Json
          processed_at?: string | null
          provider?: string
          provider_event_id?: string | null
          provider_message_id?: string | null
          received_at?: string
          send_id?: string | null
          to_email?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "email_callbacks_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "email_callbacks_send_id_fkey"
            columns: ["send_id"]
            isOneToOne: false
            referencedRelation: "email_sends"
            referencedColumns: ["id"]
          },
        ]
      }
      email_sends: {
        Row: {
          contact_id: string | null
          created_at: string
          error: string | null
          id: string
          org_id: string | null
          provider: string
          provider_message_id: string | null
          purpose: Database["public"]["Enums"]["email_purpose"]
          reminder_id: string | null
          sent_at: string | null
          status: Database["public"]["Enums"]["email_send_status"]
          subject: string | null
          to_email: string
        }
        Insert: {
          contact_id?: string | null
          created_at?: string
          error?: string | null
          id?: string
          org_id?: string | null
          provider?: string
          provider_message_id?: string | null
          purpose: Database["public"]["Enums"]["email_purpose"]
          reminder_id?: string | null
          sent_at?: string | null
          status?: Database["public"]["Enums"]["email_send_status"]
          subject?: string | null
          to_email: string
        }
        Update: {
          contact_id?: string | null
          created_at?: string
          error?: string | null
          id?: string
          org_id?: string | null
          provider?: string
          provider_message_id?: string | null
          purpose?: Database["public"]["Enums"]["email_purpose"]
          reminder_id?: string | null
          sent_at?: string | null
          status?: Database["public"]["Enums"]["email_send_status"]
          subject?: string | null
          to_email?: string
        }
        Relationships: [
          {
            foreignKeyName: "email_sends_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "email_sends_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "email_sends_reminder_id_fkey"
            columns: ["reminder_id"]
            isOneToOne: false
            referencedRelation: "reminders"
            referencedColumns: ["id"]
          },
        ]
      }
      invoices: {
        Row: {
          account_id: string
          amount: number
          created_at: string
          currency: string
          disputed_at: string | null
          due_date: string
          external_ref: string | null
          id: string
          invoice_number: string
          invoice_number_normalized: string | null
          issue_date: string
          last_promise_broken_at: string | null
          notes_net: number
          org_id: string
          promise_broken_count: number
          promised_at: string | null
          promised_date: string | null
          status: Database["public"]["Enums"]["invoice_status"]
          updated_at: string
        }
        Insert: {
          account_id: string
          amount: number
          created_at?: string
          currency?: string
          disputed_at?: string | null
          due_date: string
          external_ref?: string | null
          id?: string
          invoice_number: string
          invoice_number_normalized?: string | null
          issue_date?: string
          last_promise_broken_at?: string | null
          notes_net?: number
          org_id: string
          promise_broken_count?: number
          promised_at?: string | null
          promised_date?: string | null
          status?: Database["public"]["Enums"]["invoice_status"]
          updated_at?: string
        }
        Update: {
          account_id?: string
          amount?: number
          created_at?: string
          currency?: string
          disputed_at?: string | null
          due_date?: string
          external_ref?: string | null
          id?: string
          invoice_number?: string
          invoice_number_normalized?: string | null
          issue_date?: string
          last_promise_broken_at?: string | null
          notes_net?: number
          org_id?: string
          promise_broken_count?: number
          promised_at?: string | null
          promised_date?: string | null
          status?: Database["public"]["Enums"]["invoice_status"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "invoices_account_fk"
            columns: ["account_id", "org_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id", "org_id"]
          },
          {
            foreignKeyName: "invoices_account_fk"
            columns: ["account_id", "org_id"]
            isOneToOne: false
            referencedRelation: "v_account_balances"
            referencedColumns: ["account_id", "org_id"]
          },
          {
            foreignKeyName: "invoices_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      matter_documents: {
        Row: {
          added_at: string
          added_by: string
          added_by_user: string | null
          entry_id: string | null
          id: string
          matter_id: string
          name: string
          org_id: string
          size_bytes: number
          storage_key: string
        }
        Insert: {
          added_at?: string
          added_by: string
          added_by_user?: string | null
          entry_id?: string | null
          id?: string
          matter_id: string
          name: string
          org_id: string
          size_bytes: number
          storage_key: string
        }
        Update: {
          added_at?: string
          added_by?: string
          added_by_user?: string | null
          entry_id?: string | null
          id?: string
          matter_id?: string
          name?: string
          org_id?: string
          size_bytes?: number
          storage_key?: string
        }
        Relationships: []
      }
      matters: {
        Row: {
          account_id: string
          advocate_accepted: boolean
          advocate_id: string | null
          chat_deleted_at: string | null
          chat_expires_at: string
          chat_purge_attempts: number
          claim_amount: number
          closed_on: string | null
          created_at: string
          demand_period_days: number | null
          demand_text: string
          id: string
          next_deadline_on: string | null
          opened_by: string | null
          opened_on: string
          org_id: string
          route: string
          stage: string
          updated_at: string
        }
        Insert: {
          account_id: string
          advocate_accepted?: boolean
          advocate_id?: string | null
          chat_deleted_at?: string | null
          chat_expires_at?: string
          chat_purge_attempts?: number
          claim_amount: number
          closed_on?: string | null
          created_at?: string
          demand_period_days?: number | null
          demand_text: string
          id?: string
          next_deadline_on?: string | null
          opened_by?: string | null
          opened_on: string
          org_id: string
          route: string
          stage?: string
          updated_at?: string
        }
        Update: {
          account_id?: string
          advocate_accepted?: boolean
          advocate_id?: string | null
          chat_deleted_at?: string | null
          chat_expires_at?: string
          chat_purge_attempts?: number
          claim_amount?: number
          closed_on?: string | null
          created_at?: string
          demand_period_days?: number | null
          demand_text?: string
          id?: string
          next_deadline_on?: string | null
          opened_by?: string | null
          opened_on?: string
          org_id?: string
          route?: string
          stage?: string
          updated_at?: string
        }
        Relationships: []
      }
      org_members: {
        Row: {
          created_at: string
          org_id: string
          role: Database["public"]["Enums"]["org_role"]
          user_id: string
        }
        Insert: {
          created_at?: string
          org_id: string
          role?: Database["public"]["Enums"]["org_role"]
          user_id: string
        }
        Update: {
          created_at?: string
          org_id?: string
          role?: Database["public"]["Enums"]["org_role"]
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "org_members_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      orgs: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          name: string
          timezone: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          name: string
          timezone?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          name?: string
          timezone?: string
          updated_at?: string
        }
        Relationships: []
      }
      discount_policies: {
        Row: {
          days: number
          enabled: boolean
          grace_days: number
          grades: string[]
          gst_rate: number
          minimum: number
          note_type: string
          org_id: string
          percent: number
          remind: boolean
          updated_at: string
        }
        Insert: {
          days?: number
          enabled?: boolean
          grace_days?: number
          grades?: string[]
          gst_rate?: number
          minimum?: number
          note_type?: string
          org_id: string
          percent?: number
          remind?: boolean
          updated_at?: string
        }
        Update: {
          days?: number
          enabled?: boolean
          grace_days?: number
          grades?: string[]
          gst_rate?: number
          minimum?: number
          note_type?: string
          org_id?: string
          percent?: number
          remind?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      invoice_discount_offers: {
        Row: {
          amount: number
          closed_reason: string | null
          created_at: string
          ends_on: string
          id: string
          invoice_id: string
          nudged_at: string | null
          org_id: string
          pay_by: string
          percent: number
          sent_at: string | null
          status: string
          withdrawn_on: string | null
        }
        Insert: {
          amount: number
          closed_reason?: string | null
          created_at?: string
          ends_on: string
          id?: string
          invoice_id: string
          nudged_at?: string | null
          org_id: string
          pay_by: string
          percent: number
          sent_at?: string | null
          status?: string
          withdrawn_on?: string | null
        }
        Update: {
          amount?: number
          closed_reason?: string | null
          created_at?: string
          ends_on?: string
          id?: string
          invoice_id?: string
          nudged_at?: string | null
          org_id?: string
          pay_by?: string
          percent?: number
          sent_at?: string | null
          status?: string
          withdrawn_on?: string | null
        }
        Relationships: []
      }
      payer_grade_settings: {
        Row: {
          apply_effects: boolean
          effects: Json
          max_a: number
          max_b: number
          max_c: number
          org_id: string
          updated_at: string
        }
        Insert: {
          apply_effects?: boolean
          effects: Json
          max_a?: number
          max_b?: number
          max_c?: number
          org_id: string
          updated_at?: string
        }
        Update: {
          apply_effects?: boolean
          effects?: Json
          max_a?: number
          max_b?: number
          max_c?: number
          org_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      payments: {
        Row: {
          amount: number
          created_at: string
          currency: string
          id: string
          invoice_id: string
          method: string | null
          org_id: string
          paid_on: string
          reference: string | null
        }
        Insert: {
          amount: number
          created_at?: string
          currency: string
          id?: string
          invoice_id: string
          method?: string | null
          org_id: string
          paid_on?: string
          reference?: string | null
        }
        Update: {
          amount?: number
          created_at?: string
          currency?: string
          id?: string
          invoice_id?: string
          method?: string | null
          org_id?: string
          paid_on?: string
          reference?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "payments_invoice_fk"
            columns: ["invoice_id", "org_id", "currency"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id", "org_id", "currency"]
          },
          {
            foreignKeyName: "payments_invoice_fk"
            columns: ["invoice_id", "org_id", "currency"]
            isOneToOne: false
            referencedRelation: "v_invoice_aging"
            referencedColumns: ["invoice_id", "org_id", "currency"]
          },
          {
            foreignKeyName: "payments_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          avatar_url: string | null
          created_at: string
          display_name: string
          email: string | null
          id: string
          updated_at: string
        }
        Insert: {
          avatar_url?: string | null
          created_at?: string
          display_name: string
          email?: string | null
          id: string
          updated_at?: string
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          display_name?: string
          email?: string | null
          id?: string
          updated_at?: string
        }
        Relationships: []
      }
      reminder_events: {
        Row: {
          detail: Json | null
          id: string
          invoice_id: string
          kind: string
          occurred_at: string
          org_id: string
          reminder_id: string | null
        }
        Insert: {
          detail?: Json | null
          id?: string
          invoice_id: string
          kind: string
          occurred_at?: string
          org_id: string
          reminder_id?: string | null
        }
        Update: {
          detail?: Json | null
          id?: string
          invoice_id?: string
          kind?: string
          occurred_at?: string
          org_id?: string
          reminder_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "reminder_events_invoice_fk"
            columns: ["invoice_id", "org_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id", "org_id"]
          },
          {
            foreignKeyName: "reminder_events_invoice_fk"
            columns: ["invoice_id", "org_id"]
            isOneToOne: false
            referencedRelation: "v_invoice_aging"
            referencedColumns: ["invoice_id", "org_id"]
          },
          {
            foreignKeyName: "reminder_events_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reminder_events_reminder_id_fkey"
            columns: ["reminder_id"]
            isOneToOne: false
            referencedRelation: "reminders"
            referencedColumns: ["id"]
          },
        ]
      }
      reminder_recipients: {
        Row: {
          contact_id: string
          reminder_id: string
        }
        Insert: {
          contact_id: string
          reminder_id: string
        }
        Update: {
          contact_id?: string
          reminder_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "reminder_recipients_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reminder_recipients_reminder_id_fkey"
            columns: ["reminder_id"]
            isOneToOne: false
            referencedRelation: "reminders"
            referencedColumns: ["id"]
          },
        ]
      }
      reminders: {
        Row: {
          cancel_reason: string | null
          channel: Database["public"]["Enums"]["contact_channel"]
          claimed_at: string | null
          created_at: string
          id: string
          invoice_id: string
          org_id: string
          scheduled_for: string
          sent_at: string | null
          status: Database["public"]["Enums"]["reminder_status"]
          step: number
          tone: Database["public"]["Enums"]["reminder_tone"]
        }
        Insert: {
          cancel_reason?: string | null
          channel: Database["public"]["Enums"]["contact_channel"]
          claimed_at?: string | null
          created_at?: string
          id?: string
          invoice_id: string
          org_id: string
          scheduled_for: string
          sent_at?: string | null
          status?: Database["public"]["Enums"]["reminder_status"]
          step: number
          tone: Database["public"]["Enums"]["reminder_tone"]
        }
        Update: {
          cancel_reason?: string | null
          channel?: Database["public"]["Enums"]["contact_channel"]
          claimed_at?: string | null
          created_at?: string
          id?: string
          invoice_id?: string
          org_id?: string
          scheduled_for?: string
          sent_at?: string | null
          status?: Database["public"]["Enums"]["reminder_status"]
          step?: number
          tone?: Database["public"]["Enums"]["reminder_tone"]
        }
        Relationships: [
          {
            foreignKeyName: "reminders_invoice_fk"
            columns: ["invoice_id", "org_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id", "org_id"]
          },
          {
            foreignKeyName: "reminders_invoice_fk"
            columns: ["invoice_id", "org_id"]
            isOneToOne: false
            referencedRelation: "v_invoice_aging"
            referencedColumns: ["invoice_id", "org_id"]
          },
          {
            foreignKeyName: "reminders_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      waitlist: {
        Row: {
          company: string | null
          created_at: string
          email: string
          email_normalized: string | null
          id: string
          source: string | null
        }
        Insert: {
          company?: string | null
          created_at?: string
          email: string
          email_normalized?: string | null
          id?: string
          source?: string | null
        }
        Update: {
          company?: string | null
          created_at?: string
          email?: string
          email_normalized?: string | null
          id?: string
          source?: string | null
        }
        Relationships: []
      }
    }
    Views: {
      v_account_balances: {
        Row: {
          account_id: string | null
          account_name: string | null
          currency: string | null
          max_days_overdue: number | null
          org_id: string | null
          outstanding_amount: number | null
          outstanding_count: number | null
          overdue_amount: number | null
          overdue_count: number | null
        }
        Relationships: [
          {
            foreignKeyName: "accounts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      v_invoice_aging: {
        Row: {
          account_id: string | null
          amount: number | null
          amount_paid: number | null
          balance: number | null
          currency: string | null
          days_overdue: number | null
          due_date: string | null
          invoice_id: string | null
          invoice_number: string | null
          is_overdue: boolean | null
          issue_date: string | null
          org_id: string | null
          status: Database["public"]["Enums"]["invoice_status"] | null
        }
        Relationships: [
          {
            foreignKeyName: "invoices_account_fk"
            columns: ["account_id", "org_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id", "org_id"]
          },
          {
            foreignKeyName: "invoices_account_fk"
            columns: ["account_id", "org_id"]
            isOneToOne: false
            referencedRelation: "v_account_balances"
            referencedColumns: ["account_id", "org_id"]
          },
          {
            foreignKeyName: "invoices_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Functions: {
      note_action: {
        Args: { p_action: string; p_note: string; p_value?: string }
        Returns: string
      }
      note_create: {
        Args: {
          p_date: string
          p_invoice: string
          p_kind: string
          p_lines: Json
          p_reason: string
          p_reverses?: string
          p_supply: string
        }
        Returns: string
      }
      discount_offer_apply: {
        Args: { p_offer: string; p_allow_late?: boolean }
        Returns: string
      }
      advocate_accept_invite: {
        Args: { p_profile: Json; p_token: string }
        Returns: string
      }
      advocate_invite_status: { Args: { p_token: string }; Returns: Json }
      account_archive: {
        Args: { p_account: string; p_confirm_name: string; p_if_match: string }
        Returns: undefined
      }
      account_contact_create: {
        Args: { p_account: string; p_body: Json; p_if_match: string }
        Returns: undefined
      }
      account_contact_delete: {
        Args: { p_account: string; p_contact: string; p_if_match: string }
        Returns: undefined
      }
      account_contact_update: {
        Args: {
          p_account: string
          p_body: Json
          p_contact: string
          p_if_match: string
        }
        Returns: undefined
      }
      account_pause: {
        Args: {
          p_account: string
          p_if_match: string
          p_reason: string
          p_until: string
        }
        Returns: undefined
      }
      account_restore: {
        Args: { p_account: string; p_if_match: string }
        Returns: undefined
      }
      account_resume: {
        Args: { p_account: string; p_if_match: string }
        Returns: undefined
      }
      account_update_chasing_settings: {
        Args: { p_account: string; p_body: Json; p_if_match: string }
        Returns: undefined
      }
      account_update_escalation: {
        Args: {
          p_account: string
          p_if_match: string
          p_p1_after_days: number
          p_p2_after_days: number
        }
        Returns: undefined
      }
      accounts_ensure: {
        Args: { p_names: string[]; p_org: string }
        Returns: {
          account_id: string
          account_name: string
          requested_name: string
          was_created: boolean
        }[]
      }
      chase_alert_dismiss: { Args: { p_alert: string }; Returns: undefined }
      chase_alert_raise: {
        Args: {
          p_contact: string
          p_kind: string
          p_reason: string
          p_reminder?: string
          p_to_email?: string
        }
        Returns: boolean
      }
      chase_reminder_cancel: { Args: { p_reminder: string }; Returns: boolean }
      chase_reminder_settle: {
        Args: {
          p_reason?: string
          p_reminder: string
          p_status: Database["public"]["Enums"]["reminder_status"]
        }
        Returns: undefined
      }
      create_org: {
        Args: { p_name: string }
        Returns: {
          created_at: string
          created_by: string | null
          id: string
          name: string
          timezone: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "orgs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      email_callbacks_link: { Args: never; Returns: number }
      email_callbacks_sweep_unmatched: {
        Args: { p_older_than?: string }
        Returns: number
      }
      email_delivery_apply: {
        Args: {
          p_callback_ids: string[]
          p_contact: string
          p_last_bounced?: string
          p_state: Database["public"]["Enums"]["delivery_state"]
        }
        Returns: undefined
      }
      legal_chat_purge_due: {
        Args: { p_limit?: number }
        Returns: {
          matter_id: string
          storage_keys: string[]
        }[]
      }
      legal_add_document: {
        Args: {
          p_matter: string
          p_name: string
          p_org: string
          p_size: number
          p_viewer: string
        }
        Returns: Json
      }
      legal_create_matters: {
        Args: {
          p_advocate: string
          p_demand_text: string
          p_invoice_ids: string[]
          p_org: string
          p_route: string
        }
        Returns: string[]
      }
      legal_eligible: { Args: { p_org: string }; Returns: Json }
      legal_extend_chat: { Args: { p_matter: string }; Returns: string }
      legal_matter: {
        Args: { p_matter: string; p_org: string; p_viewer: string }
        Returns: Json
      }
      legal_matters: {
        Args: { p_org: string; p_viewer: string }
        Returns: Json
      }
      legal_post_message: {
        Args: {
          p_attachment_ids: string[]
          p_body: string
          p_matter: string
          p_org: string
          p_viewer: string
        }
        Returns: Json
      }
      legal_purge_chat: { Args: { p_matter: string }; Returns: undefined }
      legal_update_matter: {
        Args: {
          p_deadline: string
          p_matter: string
          p_stage: Database["public"]["Enums"]["matter_stage"]
        }
        Returns: undefined
      }
      legal_withdraw_message: {
        Args: {
          p_entry: string
          p_matter: string
          p_org: string
          p_viewer: string
        }
        Returns: undefined
      }
      reconcile_broken_promises: { Args: { p_org: string }; Returns: number }
      schedule_reminder: {
        Args: {
          p_channel: Database["public"]["Enums"]["contact_channel"]
          p_invoice_id: string
          p_recipients: string
          p_scheduled_for: string
          p_step: number
          p_tone: Database["public"]["Enums"]["reminder_tone"]
        }
        Returns: {
          cancel_reason: string | null
          channel: Database["public"]["Enums"]["contact_channel"]
          claimed_at: string | null
          created_at: string
          id: string
          invoice_id: string
          org_id: string
          scheduled_for: string
          sent_at: string | null
          status: Database["public"]["Enums"]["reminder_status"]
          step: number
          tone: Database["public"]["Enums"]["reminder_tone"]
        }
        SetofOptions: {
          from: "*"
          to: "reminders"
          isOneToOne: true
          isSetofReturn: false
        }
      }
    }
    Enums: {
      contact_channel: "email" | "whatsapp" | "sms"
      contact_priority: "P0" | "P1" | "P2"
      delivery_state: "verified" | "unverified" | "bounced"
      email_purpose: "reminder" | "verification"
      email_send_status: "queued" | "sent" | "failed"
      invoice_status:
        | "draft"
        | "open"
        | "partially_paid"
        | "paid"
        | "void"
        | "written_off"
      matter_route:
        | "section_43bh_notice"
        | "msefc_reference"
        | "advocate_notice"
        | "summary_suit"
      matter_stage:
        | "awaiting_acceptance"
        | "notice_drafting"
        | "notice_issued"
        | "awaiting_response"
        | "client_responded"
        | "recovered"
        | "closed"
      org_role: "owner" | "admin" | "member"
      reminder_status: "scheduled" | "sent" | "failed" | "cancelled"
      reminder_tone: "gentle" | "standard" | "firm"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      contact_channel: ["email", "whatsapp", "sms"],
      contact_priority: ["P0", "P1", "P2"],
      delivery_state: ["verified", "unverified", "bounced"],
      email_purpose: ["reminder", "verification"],
      email_send_status: ["queued", "sent", "failed"],
      invoice_status: [
        "draft",
        "open",
        "partially_paid",
        "paid",
        "void",
        "written_off",
      ],
      matter_route: [
        "section_43bh_notice",
        "msefc_reference",
        "advocate_notice",
        "summary_suit",
      ],
      matter_stage: [
        "awaiting_acceptance",
        "notice_drafting",
        "notice_issued",
        "awaiting_response",
        "client_responded",
        "recovered",
        "closed",
      ],
      org_role: ["owner", "admin", "member"],
      reminder_status: ["scheduled", "sent", "failed", "cancelled"],
      reminder_tone: ["gentle", "standard", "firm"],
    },
  },
} as const
