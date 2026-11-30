
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "graphql_public": {
          Tables: {
            [_ in never]: never
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "graphql":
{ Args: { "extensions"?: Json,"operationName"?: string,"query"?: string,"variables"?: Json }; Returns: Json
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        },"public": {
          Tables: {
            "account_reconciliations": {
                  Row: {
                    "account_id": string,"as_of_date": string,"counted_balance_centavos": number,"id": string,"ledger_balance_centavos": number,"notes": string | null,"recon_code": string,"recorded_at": string,"recorded_by": string,"status": string,"supersedes_id": string | null,"variance_centavos": number
                  }
                  ComputedFields: never
                  Insert: {
                    "account_id": string,"as_of_date": string,"counted_balance_centavos": number,"id"?: string,"ledger_balance_centavos": number,"notes"?: string | null,"recon_code"?: string,"recorded_at"?: string,"recorded_by": string,"status"?: never,"supersedes_id"?: string | null,"variance_centavos"?: never
                  }
                  Update: {
                    "account_id"?: string,"as_of_date"?: string,"counted_balance_centavos"?: number,"id"?: string,"ledger_balance_centavos"?: number,"notes"?: string | null,"recon_code"?: string,"recorded_at"?: string,"recorded_by"?: string,"status"?: never,"supersedes_id"?: string | null,"variance_centavos"?: never
                  }
                  Relationships: [
                    {
      foreignKeyName: "account_reconciliations_account_id_fkey"
      columns: ["account_id"]
isOneToOne: false
      referencedRelation: "account_balances"
      referencedColumns: ["account_id"]
    },{
      foreignKeyName: "account_reconciliations_account_id_fkey"
      columns: ["account_id"]
isOneToOne: false
      referencedRelation: "financial_accounts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "account_reconciliations_account_id_fkey"
      columns: ["account_id"]
isOneToOne: false
      referencedRelation: "latest_reconciliations"
      referencedColumns: ["account_id"]
    },{
      foreignKeyName: "account_reconciliations_recorded_by_fkey"
      columns: ["recorded_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "account_reconciliations_supersedes_id_fkey"
      columns: ["supersedes_id"]
isOneToOne: true
      referencedRelation: "account_reconciliations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "account_reconciliations_supersedes_id_fkey"
      columns: ["supersedes_id"]
isOneToOne: true
      referencedRelation: "latest_reconciliations"
      referencedColumns: ["reconciliation_id"]
    }
                  ]
                },"audit_logs": {
                  Row: {
                    "action": string,"actor_id": string | null,"actor_role": string | null,"changed_fields": (string)[] | null,"id": number,"new_data": Json | null,"occurred_at": string,"old_data": Json | null,"record_id": string | null,"table_name": string
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"actor_id"?: string | null,"actor_role"?: string | null,"changed_fields"?: (string)[] | null,"id"?: never,"new_data"?: Json | null,"occurred_at"?: string,"old_data"?: Json | null,"record_id"?: string | null,"table_name": string
                  }
                  Update: {
                    "action"?: string,"actor_id"?: string | null,"actor_role"?: string | null,"changed_fields"?: (string)[] | null,"id"?: never,"new_data"?: Json | null,"occurred_at"?: string,"old_data"?: Json | null,"record_id"?: string | null,"table_name"?: string
                  }
                  Relationships: [
                    
                  ]
                },"contribution_payment_submissions": {
                  Row: {
                    "account_hint": string | null,"amount_centavos": number,"contribution_id": string | null,"id": string,"member_id": string,"member_note": string | null,"paid_on": string,"payment_method": Database["public"]['Enums']["payment_method"],"receipt_path": string | null,"reference_no": string | null,"review_remarks": string | null,"reviewed_at": string | null,"reviewed_by": string | null,"status": Database["public"]['Enums']["contribution_status"],"submission_code": string,"submitted_at": string,"submitted_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "account_hint"?: string | null,"amount_centavos": number,"contribution_id"?: string | null,"id"?: string,"member_id": string,"member_note"?: string | null,"paid_on": string,"payment_method": Database["public"]['Enums']["payment_method"],"receipt_path"?: string | null,"reference_no"?: string | null,"review_remarks"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"status"?: Database["public"]['Enums']["contribution_status"],"submission_code"?: string,"submitted_at"?: string,"submitted_by"?: string
                  }
                  Update: {
                    "account_hint"?: string | null,"amount_centavos"?: number,"contribution_id"?: string | null,"id"?: string,"member_id"?: string,"member_note"?: string | null,"paid_on"?: string,"payment_method"?: Database["public"]['Enums']["payment_method"],"receipt_path"?: string | null,"reference_no"?: string | null,"review_remarks"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"status"?: Database["public"]['Enums']["contribution_status"],"submission_code"?: string,"submitted_at"?: string,"submitted_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "contribution_payment_submissions_account_hint_fkey"
      columns: ["account_hint"]
isOneToOne: false
      referencedRelation: "account_balances"
      referencedColumns: ["account_id"]
    },{
      foreignKeyName: "contribution_payment_submissions_account_hint_fkey"
      columns: ["account_hint"]
isOneToOne: false
      referencedRelation: "financial_accounts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contribution_payment_submissions_account_hint_fkey"
      columns: ["account_hint"]
isOneToOne: false
      referencedRelation: "latest_reconciliations"
      referencedColumns: ["account_id"]
    },{
      foreignKeyName: "contribution_payment_submissions_contribution_id_fkey"
      columns: ["contribution_id"]
isOneToOne: true
      referencedRelation: "contribution_allocation_summary"
      referencedColumns: ["contribution_id"]
    },{
      foreignKeyName: "contribution_payment_submissions_contribution_id_fkey"
      columns: ["contribution_id"]
isOneToOne: true
      referencedRelation: "contribution_details"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contribution_payment_submissions_contribution_id_fkey"
      columns: ["contribution_id"]
isOneToOne: true
      referencedRelation: "contributions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contribution_payment_submissions_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "contribution_payment_submissions_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "members"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contribution_payment_submissions_reviewed_by_fkey"
      columns: ["reviewed_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contribution_payment_submissions_submitted_by_fkey"
      columns: ["submitted_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"contribution_schedule_allocations": {
                  Row: {
                    "allocated_at": string,"amount_centavos": number,"contribution_id": string,"id": string,"member_id": string,"receipt_date": string,"reverses_allocation_id": string | null,"schedule_item_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "allocated_at"?: string,"amount_centavos": number,"contribution_id": string,"id"?: string,"member_id": string,"receipt_date": string,"reverses_allocation_id"?: string | null,"schedule_item_id": string
                  }
                  Update: {
                    "allocated_at"?: string,"amount_centavos"?: number,"contribution_id"?: string,"id"?: string,"member_id"?: string,"receipt_date"?: string,"reverses_allocation_id"?: string | null,"schedule_item_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "contribution_schedule_allocations_contribution_id_fkey"
      columns: ["contribution_id"]
isOneToOne: false
      referencedRelation: "contribution_allocation_summary"
      referencedColumns: ["contribution_id"]
    },{
      foreignKeyName: "contribution_schedule_allocations_contribution_id_fkey"
      columns: ["contribution_id"]
isOneToOne: false
      referencedRelation: "contribution_details"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contribution_schedule_allocations_contribution_id_fkey"
      columns: ["contribution_id"]
isOneToOne: false
      referencedRelation: "contributions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contribution_schedule_allocations_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "contribution_schedule_allocations_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "members"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contribution_schedule_allocations_reverses_allocation_id_fkey"
      columns: ["reverses_allocation_id"]
isOneToOne: true
      referencedRelation: "contribution_schedule_allocations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contribution_schedule_allocations_schedule_item_id_fkey"
      columns: ["schedule_item_id"]
isOneToOne: false
      referencedRelation: "contribution_schedule_item_details"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contribution_schedule_allocations_schedule_item_id_fkey"
      columns: ["schedule_item_id"]
isOneToOne: false
      referencedRelation: "contribution_schedule_items"
      referencedColumns: ["id"]
    }
                  ]
                },"contribution_schedule_items": {
                  Row: {
                    "amount_due_centavos": number,"created_at": string,"due_date": string,"grace_until": string,"id": string,"member_id": string,"plan_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_due_centavos": number,"created_at"?: string,"due_date": string,"grace_until": string,"id"?: string,"member_id": string,"plan_id"?: string | null
                  }
                  Update: {
                    "amount_due_centavos"?: number,"created_at"?: string,"due_date"?: string,"grace_until"?: string,"id"?: string,"member_id"?: string,"plan_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "contribution_schedule_items_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "contribution_schedule_items_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "members"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contribution_schedule_items_plan_id_fkey"
      columns: ["plan_id"]
isOneToOne: false
      referencedRelation: "member_contribution_plans"
      referencedColumns: ["id"]
    }
                  ]
                },"contributions": {
                  Row: {
                    "account_id": string,"amount_centavos": number,"contribution_code": string,"created_at": string,"id": string,"kind": Database["public"]['Enums']["contribution_kind"],"ledger_transaction_id": string | null,"member_id": string,"payment_method": Database["public"]['Enums']["payment_method"],"recorded_by": string,"reference_no": string | null,"remarks": string | null,"reverses_contribution_id": string | null,"status": Database["public"]['Enums']["contribution_status"],"txn_date": string,"verified_at": string | null,"verified_by": string | null,"contributions_check_ledger_link": undefined | null
                  }
                  ComputedFields: "contributions_check_ledger_link"
                  Insert: {
                    "account_id": string,"amount_centavos": number,"contribution_code"?: string,"created_at"?: string,"id"?: string,"kind"?: Database["public"]['Enums']["contribution_kind"],"ledger_transaction_id"?: string | null,"member_id": string,"payment_method": Database["public"]['Enums']["payment_method"],"recorded_by": string,"reference_no"?: string | null,"remarks"?: string | null,"reverses_contribution_id"?: string | null,"status": Database["public"]['Enums']["contribution_status"],"txn_date": string,"verified_at"?: string | null,"verified_by"?: string | null
                  }
                  Update: {
                    "account_id"?: string,"amount_centavos"?: number,"contribution_code"?: string,"created_at"?: string,"id"?: string,"kind"?: Database["public"]['Enums']["contribution_kind"],"ledger_transaction_id"?: string | null,"member_id"?: string,"payment_method"?: Database["public"]['Enums']["payment_method"],"recorded_by"?: string,"reference_no"?: string | null,"remarks"?: string | null,"reverses_contribution_id"?: string | null,"status"?: Database["public"]['Enums']["contribution_status"],"txn_date"?: string,"verified_at"?: string | null,"verified_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "contributions_account_id_fkey"
      columns: ["account_id"]
isOneToOne: false
      referencedRelation: "account_balances"
      referencedColumns: ["account_id"]
    },{
      foreignKeyName: "contributions_account_id_fkey"
      columns: ["account_id"]
isOneToOne: false
      referencedRelation: "financial_accounts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contributions_account_id_fkey"
      columns: ["account_id"]
isOneToOne: false
      referencedRelation: "latest_reconciliations"
      referencedColumns: ["account_id"]
    },{
      foreignKeyName: "contributions_ledger_transaction_id_fkey"
      columns: ["ledger_transaction_id"]
isOneToOne: true
      referencedRelation: "financial_transactions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contributions_ledger_transaction_id_fkey"
      columns: ["ledger_transaction_id"]
isOneToOne: true
      referencedRelation: "general_transactions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contributions_ledger_transaction_id_fkey"
      columns: ["ledger_transaction_id"]
isOneToOne: true
      referencedRelation: "general_transactions"
      referencedColumns: ["reversed_by_transaction_id"]
    },{
      foreignKeyName: "contributions_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "contributions_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "members"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contributions_recorded_by_fkey"
      columns: ["recorded_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contributions_reverses_contribution_id_fkey"
      columns: ["reverses_contribution_id"]
isOneToOne: true
      referencedRelation: "contribution_allocation_summary"
      referencedColumns: ["contribution_id"]
    },{
      foreignKeyName: "contributions_reverses_contribution_id_fkey"
      columns: ["reverses_contribution_id"]
isOneToOne: true
      referencedRelation: "contribution_details"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contributions_reverses_contribution_id_fkey"
      columns: ["reverses_contribution_id"]
isOneToOne: true
      referencedRelation: "contributions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contributions_verified_by_fkey"
      columns: ["verified_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"financial_accounts": {
                  Row: {
                    "account_number_last4": string | null,"created_at": string,"id": string,"institution": string | null,"is_active": boolean,"name": string,"type": Database["public"]['Enums']["account_type"],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "account_number_last4"?: string | null,"created_at"?: string,"id"?: string,"institution"?: string | null,"is_active"?: boolean,"name": string,"type": Database["public"]['Enums']["account_type"],"updated_at"?: string
                  }
                  Update: {
                    "account_number_last4"?: string | null,"created_at"?: string,"id"?: string,"institution"?: string | null,"is_active"?: boolean,"name"?: string,"type"?: Database["public"]['Enums']["account_type"],"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"financial_transactions": {
                  Row: {
                    "account_id": string,"amount_centavos": number,"approval_status": Database["public"]['Enums']["approval_status"],"approved_at": string | null,"approved_by": string | null,"category": Database["public"]['Enums']["txn_category"],"description": string,"direction": Database["public"]['Enums']["txn_direction"],"id": string,"member_id": string | null,"recorded_at": string,"recorded_by": string,"reference_no": string | null,"rejected_at": string | null,"rejected_by": string | null,"rejection_reason": string | null,"reverses_transaction_id": string | null,"source_id": string | null,"source_table": string | null,"txn_code": string,"txn_date": string,"txn_type": Database["public"]['Enums']["txn_type"]
                  }
                  ComputedFields: never
                  Insert: {
                    "account_id": string,"amount_centavos": number,"approval_status"?: Database["public"]['Enums']["approval_status"],"approved_at"?: string | null,"approved_by"?: string | null,"category"?: Database["public"]['Enums']["txn_category"],"description": string,"direction": Database["public"]['Enums']["txn_direction"],"id"?: string,"member_id"?: string | null,"recorded_at"?: string,"recorded_by": string,"reference_no"?: string | null,"rejected_at"?: string | null,"rejected_by"?: string | null,"rejection_reason"?: string | null,"reverses_transaction_id"?: string | null,"source_id"?: string | null,"source_table"?: string | null,"txn_code"?: string,"txn_date": string,"txn_type": Database["public"]['Enums']["txn_type"]
                  }
                  Update: {
                    "account_id"?: string,"amount_centavos"?: number,"approval_status"?: Database["public"]['Enums']["approval_status"],"approved_at"?: string | null,"approved_by"?: string | null,"category"?: Database["public"]['Enums']["txn_category"],"description"?: string,"direction"?: Database["public"]['Enums']["txn_direction"],"id"?: string,"member_id"?: string | null,"recorded_at"?: string,"recorded_by"?: string,"reference_no"?: string | null,"rejected_at"?: string | null,"rejected_by"?: string | null,"rejection_reason"?: string | null,"reverses_transaction_id"?: string | null,"source_id"?: string | null,"source_table"?: string | null,"txn_code"?: string,"txn_date"?: string,"txn_type"?: Database["public"]['Enums']["txn_type"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "financial_transactions_account_id_fkey"
      columns: ["account_id"]
isOneToOne: false
      referencedRelation: "account_balances"
      referencedColumns: ["account_id"]
    },{
      foreignKeyName: "financial_transactions_account_id_fkey"
      columns: ["account_id"]
isOneToOne: false
      referencedRelation: "financial_accounts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "financial_transactions_account_id_fkey"
      columns: ["account_id"]
isOneToOne: false
      referencedRelation: "latest_reconciliations"
      referencedColumns: ["account_id"]
    },{
      foreignKeyName: "financial_transactions_approved_by_fkey"
      columns: ["approved_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "financial_transactions_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "financial_transactions_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "members"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "financial_transactions_recorded_by_fkey"
      columns: ["recorded_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "financial_transactions_rejected_by_fkey"
      columns: ["rejected_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "financial_transactions_reverses_transaction_id_fkey"
      columns: ["reverses_transaction_id"]
isOneToOne: true
      referencedRelation: "financial_transactions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "financial_transactions_reverses_transaction_id_fkey"
      columns: ["reverses_transaction_id"]
isOneToOne: true
      referencedRelation: "general_transactions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "financial_transactions_reverses_transaction_id_fkey"
      columns: ["reverses_transaction_id"]
isOneToOne: true
      referencedRelation: "general_transactions"
      referencedColumns: ["reversed_by_transaction_id"]
    }
                  ]
                },"fund_transfers": {
                  Row: {
                    "amount_centavos": number,"approved_at": string | null,"approved_by": string | null,"created_at": string,"description": string | null,"from_account_id": string,"id": string,"in_transaction_id": string,"out_transaction_id": string,"recorded_by": string,"reference_no": string | null,"rejected_at": string | null,"rejected_by": string | null,"rejection_reason": string | null,"reverses_transfer_id": string | null,"status": Database["public"]['Enums']["approval_status"],"to_account_id": string,"transfer_code": string,"transfer_date": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_centavos": number,"approved_at"?: string | null,"approved_by"?: string | null,"created_at"?: string,"description"?: string | null,"from_account_id": string,"id"?: string,"in_transaction_id": string,"out_transaction_id": string,"recorded_by": string,"reference_no"?: string | null,"rejected_at"?: string | null,"rejected_by"?: string | null,"rejection_reason"?: string | null,"reverses_transfer_id"?: string | null,"status"?: Database["public"]['Enums']["approval_status"],"to_account_id": string,"transfer_code"?: string,"transfer_date": string
                  }
                  Update: {
                    "amount_centavos"?: number,"approved_at"?: string | null,"approved_by"?: string | null,"created_at"?: string,"description"?: string | null,"from_account_id"?: string,"id"?: string,"in_transaction_id"?: string,"out_transaction_id"?: string,"recorded_by"?: string,"reference_no"?: string | null,"rejected_at"?: string | null,"rejected_by"?: string | null,"rejection_reason"?: string | null,"reverses_transfer_id"?: string | null,"status"?: Database["public"]['Enums']["approval_status"],"to_account_id"?: string,"transfer_code"?: string,"transfer_date"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "fund_transfers_approved_by_fkey"
      columns: ["approved_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fund_transfers_from_account_id_fkey"
      columns: ["from_account_id"]
isOneToOne: false
      referencedRelation: "account_balances"
      referencedColumns: ["account_id"]
    },{
      foreignKeyName: "fund_transfers_from_account_id_fkey"
      columns: ["from_account_id"]
isOneToOne: false
      referencedRelation: "financial_accounts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fund_transfers_from_account_id_fkey"
      columns: ["from_account_id"]
isOneToOne: false
      referencedRelation: "latest_reconciliations"
      referencedColumns: ["account_id"]
    },{
      foreignKeyName: "fund_transfers_in_transaction_id_fkey"
      columns: ["in_transaction_id"]
isOneToOne: true
      referencedRelation: "financial_transactions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fund_transfers_in_transaction_id_fkey"
      columns: ["in_transaction_id"]
isOneToOne: true
      referencedRelation: "general_transactions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fund_transfers_in_transaction_id_fkey"
      columns: ["in_transaction_id"]
isOneToOne: true
      referencedRelation: "general_transactions"
      referencedColumns: ["reversed_by_transaction_id"]
    },{
      foreignKeyName: "fund_transfers_out_transaction_id_fkey"
      columns: ["out_transaction_id"]
isOneToOne: true
      referencedRelation: "financial_transactions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fund_transfers_out_transaction_id_fkey"
      columns: ["out_transaction_id"]
isOneToOne: true
      referencedRelation: "general_transactions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fund_transfers_out_transaction_id_fkey"
      columns: ["out_transaction_id"]
isOneToOne: true
      referencedRelation: "general_transactions"
      referencedColumns: ["reversed_by_transaction_id"]
    },{
      foreignKeyName: "fund_transfers_recorded_by_fkey"
      columns: ["recorded_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fund_transfers_rejected_by_fkey"
      columns: ["rejected_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fund_transfers_reverses_transfer_id_fkey"
      columns: ["reverses_transfer_id"]
isOneToOne: true
      referencedRelation: "fund_transfer_details"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fund_transfers_reverses_transfer_id_fkey"
      columns: ["reverses_transfer_id"]
isOneToOne: true
      referencedRelation: "fund_transfer_details"
      referencedColumns: ["reversed_by_transfer_id"]
    },{
      foreignKeyName: "fund_transfers_reverses_transfer_id_fkey"
      columns: ["reverses_transfer_id"]
isOneToOne: true
      referencedRelation: "fund_transfers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fund_transfers_to_account_id_fkey"
      columns: ["to_account_id"]
isOneToOne: false
      referencedRelation: "account_balances"
      referencedColumns: ["account_id"]
    },{
      foreignKeyName: "fund_transfers_to_account_id_fkey"
      columns: ["to_account_id"]
isOneToOne: false
      referencedRelation: "financial_accounts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fund_transfers_to_account_id_fkey"
      columns: ["to_account_id"]
isOneToOne: false
      referencedRelation: "latest_reconciliations"
      referencedColumns: ["account_id"]
    }
                  ]
                },"late_posted_transactions": {
                  Row: {
                    "affected_period_id": string,"amount_centavos": number,"attributed_period_id": string | null,"booking_on": string,"category": Database["public"]['Enums']["txn_category"],"direction": Database["public"]['Enums']["txn_direction"],"entered_at": string,"entered_by": string,"entered_by_profile": string | null,"id": string,"original_txn_date": string,"resolution_reason": string | null,"resolved_at": string | null,"resolved_by": string | null,"self_resolved": boolean | null,"status": string,"transaction_id": string,"txn_type": Database["public"]['Enums']["txn_type"]
                  }
                  ComputedFields: never
                  Insert: {
                    "affected_period_id": string,"amount_centavos": number,"attributed_period_id"?: string | null,"booking_on": string,"category": Database["public"]['Enums']["txn_category"],"direction": Database["public"]['Enums']["txn_direction"],"entered_at"?: string,"entered_by": string,"entered_by_profile"?: string | null,"id"?: string,"original_txn_date": string,"resolution_reason"?: string | null,"resolved_at"?: string | null,"resolved_by"?: string | null,"self_resolved"?: never,"status"?: string,"transaction_id": string,"txn_type": Database["public"]['Enums']["txn_type"]
                  }
                  Update: {
                    "affected_period_id"?: string,"amount_centavos"?: number,"attributed_period_id"?: string | null,"booking_on"?: string,"category"?: Database["public"]['Enums']["txn_category"],"direction"?: Database["public"]['Enums']["txn_direction"],"entered_at"?: string,"entered_by"?: string,"entered_by_profile"?: string | null,"id"?: string,"original_txn_date"?: string,"resolution_reason"?: string | null,"resolved_at"?: string | null,"resolved_by"?: string | null,"self_resolved"?: never,"status"?: string,"transaction_id"?: string,"txn_type"?: Database["public"]['Enums']["txn_type"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "late_posted_transactions_affected_period_id_fkey"
      columns: ["affected_period_id"]
isOneToOne: false
      referencedRelation: "profit_sharing_periods"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "late_posted_transactions_attributed_period_id_fkey"
      columns: ["attributed_period_id"]
isOneToOne: false
      referencedRelation: "profit_sharing_periods"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "late_posted_transactions_entered_by_profile_fkey"
      columns: ["entered_by_profile"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "late_posted_transactions_resolved_by_fkey"
      columns: ["resolved_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "late_posted_transactions_transaction_id_fkey"
      columns: ["transaction_id"]
isOneToOne: true
      referencedRelation: "financial_transactions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "late_posted_transactions_transaction_id_fkey"
      columns: ["transaction_id"]
isOneToOne: true
      referencedRelation: "general_transactions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "late_posted_transactions_transaction_id_fkey"
      columns: ["transaction_id"]
isOneToOne: true
      referencedRelation: "general_transactions"
      referencedColumns: ["reversed_by_transaction_id"]
    }
                  ]
                },"loan_applications": {
                  Row: {
                    "application_code": string,"id": string,"member_id": string,"purpose": string,"requested_amount_centavos": number,"requested_term_months": number,"submitted_at": string,"submitted_by": string,"submitted_by_admin": boolean
                  }
                  ComputedFields: never
                  Insert: {
                    "application_code"?: string,"id"?: string,"member_id": string,"purpose": string,"requested_amount_centavos": number,"requested_term_months": number,"submitted_at"?: string,"submitted_by": string,"submitted_by_admin"?: boolean
                  }
                  Update: {
                    "application_code"?: string,"id"?: string,"member_id"?: string,"purpose"?: string,"requested_amount_centavos"?: number,"requested_term_months"?: number,"submitted_at"?: string,"submitted_by"?: string,"submitted_by_admin"?: boolean
                  }
                  Relationships: [
                    {
      foreignKeyName: "loan_applications_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "loan_applications_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "members"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loan_applications_submitted_by_fkey"
      columns: ["submitted_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"loan_overdue_evaluations": {
                  Row: {
                    "actor_id": string | null,"balance_centavos": number,"created_at": string,"due_date": string | null,"evaluated_on": string,"grace_days": number,"grace_ends_on": string | null,"id": number,"interest_paid_by_grace_centavos": number,"interest_paid_to_date_centavos": number,"interest_shortfall_centavos": number,"loan_id": string,"maturity_flag": boolean,"maturity_rule_enabled": boolean,"member_id": string,"new_status": Database["public"]['Enums']["loan_status"],"obligation_centavos": number,"previous_status": Database["public"]['Enums']["loan_status"],"reason": string | null,"reminder_no": number | null,"result": string,"source": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string | null,"balance_centavos": number,"created_at"?: string,"due_date"?: string | null,"evaluated_on": string,"grace_days": number,"grace_ends_on"?: string | null,"id"?: never,"interest_paid_by_grace_centavos": number,"interest_paid_to_date_centavos": number,"interest_shortfall_centavos": number,"loan_id": string,"maturity_flag": boolean,"maturity_rule_enabled": boolean,"member_id": string,"new_status": Database["public"]['Enums']["loan_status"],"obligation_centavos": number,"previous_status": Database["public"]['Enums']["loan_status"],"reason"?: string | null,"reminder_no"?: number | null,"result": string,"source": string
                  }
                  Update: {
                    "actor_id"?: string | null,"balance_centavos"?: number,"created_at"?: string,"due_date"?: string | null,"evaluated_on"?: string,"grace_days"?: number,"grace_ends_on"?: string | null,"id"?: never,"interest_paid_by_grace_centavos"?: number,"interest_paid_to_date_centavos"?: number,"interest_shortfall_centavos"?: number,"loan_id"?: string,"maturity_flag"?: boolean,"maturity_rule_enabled"?: boolean,"member_id"?: string,"new_status"?: Database["public"]['Enums']["loan_status"],"obligation_centavos"?: number,"previous_status"?: Database["public"]['Enums']["loan_status"],"reason"?: string | null,"reminder_no"?: number | null,"result"?: string,"source"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "loan_overdue_evaluations_actor_id_fkey"
      columns: ["actor_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loan_overdue_evaluations_loan_id_fkey"
      columns: ["loan_id"]
isOneToOne: false
      referencedRelation: "loan_balances"
      referencedColumns: ["loan_id"]
    },{
      foreignKeyName: "loan_overdue_evaluations_loan_id_fkey"
      columns: ["loan_id"]
isOneToOne: false
      referencedRelation: "loan_details"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loan_overdue_evaluations_loan_id_fkey"
      columns: ["loan_id"]
isOneToOne: false
      referencedRelation: "loans"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loan_overdue_evaluations_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "loan_overdue_evaluations_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "members"
      referencedColumns: ["id"]
    }
                  ]
                },"loan_reminder_schedule": {
                  Row: {
                    "created_at": string,"due_date": string,"installment_no": number,"loan_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"due_date": string,"installment_no": number,"loan_id": string
                  }
                  Update: {
                    "created_at"?: string,"due_date"?: string,"installment_no"?: number,"loan_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "loan_reminder_schedule_loan_id_fkey"
      columns: ["loan_id"]
isOneToOne: false
      referencedRelation: "loan_balances"
      referencedColumns: ["loan_id"]
    },{
      foreignKeyName: "loan_reminder_schedule_loan_id_fkey"
      columns: ["loan_id"]
isOneToOne: false
      referencedRelation: "loan_details"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loan_reminder_schedule_loan_id_fkey"
      columns: ["loan_id"]
isOneToOne: false
      referencedRelation: "loans"
      referencedColumns: ["id"]
    }
                  ]
                },"loan_repayment_submissions": {
                  Row: {
                    "account_hint": string | null,"amount_centavos": number,"id": string,"loan_id": string,"member_id": string,"member_note": string | null,"paid_on": string,"payment_method": Database["public"]['Enums']["payment_method"],"receipt_path": string | null,"reference_no": string | null,"repayment_id": string | null,"review_remarks": string | null,"reviewed_at": string | null,"reviewed_by": string | null,"status": Database["public"]['Enums']["contribution_status"],"submission_code": string,"submitted_at": string,"submitted_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "account_hint"?: string | null,"amount_centavos": number,"id"?: string,"loan_id": string,"member_id": string,"member_note"?: string | null,"paid_on": string,"payment_method": Database["public"]['Enums']["payment_method"],"receipt_path"?: string | null,"reference_no"?: string | null,"repayment_id"?: string | null,"review_remarks"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"status"?: Database["public"]['Enums']["contribution_status"],"submission_code"?: string,"submitted_at"?: string,"submitted_by": string
                  }
                  Update: {
                    "account_hint"?: string | null,"amount_centavos"?: number,"id"?: string,"loan_id"?: string,"member_id"?: string,"member_note"?: string | null,"paid_on"?: string,"payment_method"?: Database["public"]['Enums']["payment_method"],"receipt_path"?: string | null,"reference_no"?: string | null,"repayment_id"?: string | null,"review_remarks"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"status"?: Database["public"]['Enums']["contribution_status"],"submission_code"?: string,"submitted_at"?: string,"submitted_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "loan_repayment_submissions_account_hint_fkey"
      columns: ["account_hint"]
isOneToOne: false
      referencedRelation: "account_balances"
      referencedColumns: ["account_id"]
    },{
      foreignKeyName: "loan_repayment_submissions_account_hint_fkey"
      columns: ["account_hint"]
isOneToOne: false
      referencedRelation: "financial_accounts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loan_repayment_submissions_account_hint_fkey"
      columns: ["account_hint"]
isOneToOne: false
      referencedRelation: "latest_reconciliations"
      referencedColumns: ["account_id"]
    },{
      foreignKeyName: "loan_repayment_submissions_loan_id_fkey"
      columns: ["loan_id"]
isOneToOne: false
      referencedRelation: "loan_balances"
      referencedColumns: ["loan_id"]
    },{
      foreignKeyName: "loan_repayment_submissions_loan_id_fkey"
      columns: ["loan_id"]
isOneToOne: false
      referencedRelation: "loan_details"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loan_repayment_submissions_loan_id_fkey"
      columns: ["loan_id"]
isOneToOne: false
      referencedRelation: "loans"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loan_repayment_submissions_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "loan_repayment_submissions_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "members"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loan_repayment_submissions_repayment_fk"
      columns: ["repayment_id"]
isOneToOne: true
      referencedRelation: "loan_repayments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loan_repayment_submissions_repayment_fk"
      columns: ["repayment_id"]
isOneToOne: true
      referencedRelation: "loan_statement"
      referencedColumns: ["repayment_id"]
    },{
      foreignKeyName: "loan_repayment_submissions_reviewed_by_fkey"
      columns: ["reviewed_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loan_repayment_submissions_submitted_by_fkey"
      columns: ["submitted_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"loan_repayments": {
                  Row: {
                    "account_id": string,"amount_centavos": number,"created_at": string,"id": string,"ledger_transaction_id": string,"loan_id": string,"member_id": string,"paid_on": string,"payment_method": Database["public"]['Enums']["payment_method"],"posting_seq": number,"recorded_by": string,"reference_no": string | null,"remarks": string | null,"repayment_code": string,"status": Database["public"]['Enums']["contribution_status"],"submission_id": string | null,"verified_at": string,"verified_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "account_id": string,"amount_centavos": number,"created_at"?: string,"id"?: string,"ledger_transaction_id": string,"loan_id": string,"member_id": string,"paid_on": string,"payment_method": Database["public"]['Enums']["payment_method"],"posting_seq": number,"recorded_by": string,"reference_no"?: string | null,"remarks"?: string | null,"repayment_code"?: string,"status"?: Database["public"]['Enums']["contribution_status"],"submission_id"?: string | null,"verified_at"?: string,"verified_by": string
                  }
                  Update: {
                    "account_id"?: string,"amount_centavos"?: number,"created_at"?: string,"id"?: string,"ledger_transaction_id"?: string,"loan_id"?: string,"member_id"?: string,"paid_on"?: string,"payment_method"?: Database["public"]['Enums']["payment_method"],"posting_seq"?: number,"recorded_by"?: string,"reference_no"?: string | null,"remarks"?: string | null,"repayment_code"?: string,"status"?: Database["public"]['Enums']["contribution_status"],"submission_id"?: string | null,"verified_at"?: string,"verified_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "loan_repayments_account_id_fkey"
      columns: ["account_id"]
isOneToOne: false
      referencedRelation: "account_balances"
      referencedColumns: ["account_id"]
    },{
      foreignKeyName: "loan_repayments_account_id_fkey"
      columns: ["account_id"]
isOneToOne: false
      referencedRelation: "financial_accounts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loan_repayments_account_id_fkey"
      columns: ["account_id"]
isOneToOne: false
      referencedRelation: "latest_reconciliations"
      referencedColumns: ["account_id"]
    },{
      foreignKeyName: "loan_repayments_ledger_transaction_id_fkey"
      columns: ["ledger_transaction_id"]
isOneToOne: true
      referencedRelation: "financial_transactions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loan_repayments_ledger_transaction_id_fkey"
      columns: ["ledger_transaction_id"]
isOneToOne: true
      referencedRelation: "general_transactions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loan_repayments_ledger_transaction_id_fkey"
      columns: ["ledger_transaction_id"]
isOneToOne: true
      referencedRelation: "general_transactions"
      referencedColumns: ["reversed_by_transaction_id"]
    },{
      foreignKeyName: "loan_repayments_loan_id_fkey"
      columns: ["loan_id"]
isOneToOne: false
      referencedRelation: "loan_balances"
      referencedColumns: ["loan_id"]
    },{
      foreignKeyName: "loan_repayments_loan_id_fkey"
      columns: ["loan_id"]
isOneToOne: false
      referencedRelation: "loan_details"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loan_repayments_loan_id_fkey"
      columns: ["loan_id"]
isOneToOne: false
      referencedRelation: "loans"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loan_repayments_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "loan_repayments_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "members"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loan_repayments_recorded_by_fkey"
      columns: ["recorded_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loan_repayments_submission_id_fkey"
      columns: ["submission_id"]
isOneToOne: true
      referencedRelation: "loan_repayment_submissions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loan_repayments_verified_by_fkey"
      columns: ["verified_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"loan_state": {
                  Row: {
                    "accrued_from": string,"interest_carry_den": number,"interest_carry_num": number,"loan_id": string,"principal_outstanding_centavos": number,"unpaid_interest_centavos": number,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accrued_from": string,"interest_carry_den": number,"interest_carry_num": number,"loan_id": string,"principal_outstanding_centavos": number,"unpaid_interest_centavos": number,"updated_at"?: string
                  }
                  Update: {
                    "accrued_from"?: string,"interest_carry_den"?: number,"interest_carry_num"?: number,"loan_id"?: string,"principal_outstanding_centavos"?: number,"unpaid_interest_centavos"?: number,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "loan_state_loan_id_fkey"
      columns: ["loan_id"]
isOneToOne: true
      referencedRelation: "loan_balances"
      referencedColumns: ["loan_id"]
    },{
      foreignKeyName: "loan_state_loan_id_fkey"
      columns: ["loan_id"]
isOneToOne: true
      referencedRelation: "loan_details"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loan_state_loan_id_fkey"
      columns: ["loan_id"]
isOneToOne: true
      referencedRelation: "loans"
      referencedColumns: ["id"]
    }
                  ]
                },"loans": {
                  Row: {
                    "application_id": string,"created_at": string,"day_count_convention": string | null,"due_date": string | null,"id": string,"loan_code": string,"loan_date": string | null,"member_id": string,"monthly_rate_percent": number | null,"principal_centavos": number | null,"released_at": string | null,"released_by": string | null,"review_remarks": string | null,"reviewed_at": string | null,"reviewed_by": string | null,"self_approved": boolean,"self_released": boolean,"status": Database["public"]['Enums']["loan_status"],"term_months": number | null,"updated_at": string,"loan_review_require_allowed": boolean | null
                  }
                  ComputedFields: "loan_review_require_allowed"
                  Insert: {
                    "application_id": string,"created_at"?: string,"day_count_convention"?: string | null,"due_date"?: string | null,"id"?: string,"loan_code"?: string,"loan_date"?: string | null,"member_id": string,"monthly_rate_percent"?: number | null,"principal_centavos"?: number | null,"released_at"?: string | null,"released_by"?: string | null,"review_remarks"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"self_approved"?: boolean,"self_released"?: boolean,"status"?: Database["public"]['Enums']["loan_status"],"term_months"?: number | null,"updated_at"?: string
                  }
                  Update: {
                    "application_id"?: string,"created_at"?: string,"day_count_convention"?: string | null,"due_date"?: string | null,"id"?: string,"loan_code"?: string,"loan_date"?: string | null,"member_id"?: string,"monthly_rate_percent"?: number | null,"principal_centavos"?: number | null,"released_at"?: string | null,"released_by"?: string | null,"review_remarks"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"self_approved"?: boolean,"self_released"?: boolean,"status"?: Database["public"]['Enums']["loan_status"],"term_months"?: number | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "loans_application_id_fkey"
      columns: ["application_id"]
isOneToOne: true
      referencedRelation: "loan_applications"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loans_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "loans_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "members"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loans_released_by_fkey"
      columns: ["released_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loans_reviewed_by_fkey"
      columns: ["reviewed_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"member_contribution_plans": {
                  Row: {
                    "amount_centavos": number,"approved_at": string,"approved_by": string,"due_days": (number)[],"effective_from": string,"effective_to": string | null,"end_reason": string | null,"ended_at": string | null,"ended_by": string | null,"id": string,"member_id": string,"reason": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_centavos": number,"approved_at"?: string,"approved_by": string,"due_days": (number)[],"effective_from": string,"effective_to"?: string | null,"end_reason"?: string | null,"ended_at"?: string | null,"ended_by"?: string | null,"id"?: string,"member_id": string,"reason": string
                  }
                  Update: {
                    "amount_centavos"?: number,"approved_at"?: string,"approved_by"?: string,"due_days"?: (number)[],"effective_from"?: string,"effective_to"?: string | null,"end_reason"?: string | null,"ended_at"?: string | null,"ended_by"?: string | null,"id"?: string,"member_id"?: string,"reason"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "member_contribution_plans_approved_by_fkey"
      columns: ["approved_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "member_contribution_plans_ended_by_fkey"
      columns: ["ended_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "member_contribution_plans_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "member_contribution_plans_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "members"
      referencedColumns: ["id"]
    }
                  ]
                },"member_notes": {
                  Row: {
                    "created_at": string,"member_id": string,"notes": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"member_id": string,"notes"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"member_id"?: string,"notes"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "member_notes_member_id_fkey"
      columns: ["member_id"]
isOneToOne: true
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "member_notes_member_id_fkey"
      columns: ["member_id"]
isOneToOne: true
      referencedRelation: "members"
      referencedColumns: ["id"]
    }
                  ]
                },"member_reactivations": {
                  Row: {
                    "id": number,"member_id": string,"previous_status": Database["public"]['Enums']["member_status"],"reactivated_on": string,"recorded_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: never,"member_id": string,"previous_status": Database["public"]['Enums']["member_status"],"reactivated_on": string,"recorded_at"?: string
                  }
                  Update: {
                    "id"?: never,"member_id"?: string,"previous_status"?: Database["public"]['Enums']["member_status"],"reactivated_on"?: string,"recorded_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "member_reactivations_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "member_reactivations_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "members"
      referencedColumns: ["id"]
    }
                  ]
                },"members": {
                  Row: {
                    "contact_number": string | null,"created_at": string,"date_joined": string,"email": string | null,"full_name": string,"id": string,"member_code": string,"status": Database["public"]['Enums']["member_status"],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "contact_number"?: string | null,"created_at"?: string,"date_joined"?: string,"email"?: string | null,"full_name": string,"id"?: string,"member_code"?: string,"status"?: Database["public"]['Enums']["member_status"],"updated_at"?: string
                  }
                  Update: {
                    "contact_number"?: string | null,"created_at"?: string,"date_joined"?: string,"email"?: string | null,"full_name"?: string,"id"?: string,"member_code"?: string,"status"?: Database["public"]['Enums']["member_status"],"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"membership_applications": {
                  Row: {
                    "contact_number": string,"email": string,"full_name": string,"id": string,"member_id": string | null,"notes": string | null,"review_remarks": string | null,"reviewed_at": string | null,"reviewed_by": string | null,"status": Database["public"]['Enums']["application_status"],"submitted_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "contact_number": string,"email": string,"full_name": string,"id"?: string,"member_id"?: string | null,"notes"?: string | null,"review_remarks"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"status"?: Database["public"]['Enums']["application_status"],"submitted_at"?: string
                  }
                  Update: {
                    "contact_number"?: string,"email"?: string,"full_name"?: string,"id"?: string,"member_id"?: string | null,"notes"?: string | null,"review_remarks"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"status"?: Database["public"]['Enums']["application_status"],"submitted_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "membership_applications_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "membership_applications_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "members"
      referencedColumns: ["id"]
    }
                  ]
                },"notifications": {
                  Row: {
                    "audience": Database["public"]['Enums']["app_role"],"body": string,"category": Database["public"]['Enums']["notification_category"],"created_at": string,"entity_id": string | null,"entity_ref": string | null,"entity_type": string | null,"event_key": string,"id": string,"is_unread": boolean | null,"link_path": string | null,"read_at": string | null,"recipient_profile_id": string,"severity": Database["public"]['Enums']["notification_severity"],"status_label": string | null,"title": string
                  }
                  ComputedFields: never
                  Insert: {
                    "audience": Database["public"]['Enums']["app_role"],"body"?: string,"category": Database["public"]['Enums']["notification_category"],"created_at"?: string,"entity_id"?: string | null,"entity_ref"?: string | null,"entity_type"?: string | null,"event_key": string,"id"?: string,"is_unread"?: never,"link_path"?: string | null,"read_at"?: string | null,"recipient_profile_id": string,"severity": Database["public"]['Enums']["notification_severity"],"status_label"?: string | null,"title": string
                  }
                  Update: {
                    "audience"?: Database["public"]['Enums']["app_role"],"body"?: string,"category"?: Database["public"]['Enums']["notification_category"],"created_at"?: string,"entity_id"?: string | null,"entity_ref"?: string | null,"entity_type"?: string | null,"event_key"?: string,"id"?: string,"is_unread"?: never,"link_path"?: string | null,"read_at"?: string | null,"recipient_profile_id"?: string,"severity"?: Database["public"]['Enums']["notification_severity"],"status_label"?: string | null,"title"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "notifications_recipient_profile_id_fkey"
      columns: ["recipient_profile_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"profiles": {
                  Row: {
                    "created_at": string,"id": string,"linked_member_id": string | null,"member_id": string | null,"must_change_password": boolean,"role": Database["public"]['Enums']["app_role"],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id": string,"linked_member_id"?: string | null,"member_id"?: string | null,"must_change_password"?: boolean,"role"?: Database["public"]['Enums']["app_role"],"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"linked_member_id"?: string | null,"member_id"?: string | null,"must_change_password"?: boolean,"role"?: Database["public"]['Enums']["app_role"],"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "profiles_linked_member_id_fkey"
      columns: ["linked_member_id"]
isOneToOne: true
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "profiles_linked_member_id_fkey"
      columns: ["linked_member_id"]
isOneToOne: true
      referencedRelation: "members"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "profiles_member_id_fkey"
      columns: ["member_id"]
isOneToOne: true
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "profiles_member_id_fkey"
      columns: ["member_id"]
isOneToOne: true
      referencedRelation: "members"
      referencedColumns: ["id"]
    }
                  ]
                },"profit_period_adjustments": {
                  Row: {
                    "adjustment_centavos": number | null,"adjustment_code": string,"approved_at": string | null,"approved_by": string | null,"id": string,"kind": string,"original_values": NonNullable<Json>,"period_id": string,"reason": string,"rejected_at": string | null,"rejected_by": string | null,"rejection_reason": string | null,"requested_at": string,"requested_by": string,"restated_values": NonNullable<Json>,"self_approved": boolean | null,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "adjustment_centavos"?: number | null,"adjustment_code"?: string,"approved_at"?: string | null,"approved_by"?: string | null,"id"?: string,"kind": string,"original_values": NonNullable<Json>,"period_id": string,"reason": string,"rejected_at"?: string | null,"rejected_by"?: string | null,"rejection_reason"?: string | null,"requested_at"?: string,"requested_by": string,"restated_values": NonNullable<Json>,"self_approved"?: never,"status"?: string
                  }
                  Update: {
                    "adjustment_centavos"?: number | null,"adjustment_code"?: string,"approved_at"?: string | null,"approved_by"?: string | null,"id"?: string,"kind"?: string,"original_values"?: NonNullable<Json>,"period_id"?: string,"reason"?: string,"rejected_at"?: string | null,"rejected_by"?: string | null,"rejection_reason"?: string | null,"requested_at"?: string,"requested_by"?: string,"restated_values"?: NonNullable<Json>,"self_approved"?: never,"status"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "profit_period_adjustments_approved_by_fkey"
      columns: ["approved_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "profit_period_adjustments_period_id_fkey"
      columns: ["period_id"]
isOneToOne: false
      referencedRelation: "profit_sharing_periods"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "profit_period_adjustments_rejected_by_fkey"
      columns: ["rejected_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "profit_period_adjustments_requested_by_fkey"
      columns: ["requested_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"profit_share_credits": {
                  Row: {
                    "amount_centavos": number,"credit_code": string,"id": string,"member_id": string,"period_id": string,"posted_at": string,"posted_by": string,"posted_on": string,"reason": string | null,"reverses_credit_id": string | null,"run_id": string,"self_posted": boolean
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_centavos": number,"credit_code": string,"id"?: string,"member_id": string,"period_id": string,"posted_at"?: string,"posted_by": string,"posted_on": string,"reason"?: string | null,"reverses_credit_id"?: string | null,"run_id": string,"self_posted"?: boolean
                  }
                  Update: {
                    "amount_centavos"?: number,"credit_code"?: string,"id"?: string,"member_id"?: string,"period_id"?: string,"posted_at"?: string,"posted_by"?: string,"posted_on"?: string,"reason"?: string | null,"reverses_credit_id"?: string | null,"run_id"?: string,"self_posted"?: boolean
                  }
                  Relationships: [
                    {
      foreignKeyName: "profit_share_credits_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "profit_share_credits_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "members"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "profit_share_credits_period_id_fkey"
      columns: ["period_id"]
isOneToOne: false
      referencedRelation: "profit_sharing_periods"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "profit_share_credits_posted_by_fkey"
      columns: ["posted_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "profit_share_credits_reverses_credit_id_fkey"
      columns: ["reverses_credit_id"]
isOneToOne: true
      referencedRelation: "profit_share_credits"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "profit_share_credits_run_id_fkey"
      columns: ["run_id"]
isOneToOne: false
      referencedRelation: "profit_share_runs"
      referencedColumns: ["id"]
    }
                  ]
                },"profit_share_lines": {
                  Row: {
                    "admin_override": string | null,"date_joined": string,"eligibility_status": string,"eligible_amount": number,"eligible_units": number,"final_share_centavos": number,"floor_share_centavos": number,"ineligibility_reason": string | null,"member_code": string,"member_id": string,"member_name": string,"override_reason": string | null,"raw_share": number,"rounding_adjustment_centavos": number,"run_id": string,"share_remainder": number,"status_at_cutoff": Database["public"]['Enums']["member_status"],"weight": number
                  }
                  ComputedFields: never
                  Insert: {
                    "admin_override"?: string | null,"date_joined": string,"eligibility_status": string,"eligible_amount": number,"eligible_units": number,"final_share_centavos": number,"floor_share_centavos": number,"ineligibility_reason"?: string | null,"member_code": string,"member_id": string,"member_name": string,"override_reason"?: string | null,"raw_share": number,"rounding_adjustment_centavos": number,"run_id": string,"share_remainder": number,"status_at_cutoff": Database["public"]['Enums']["member_status"],"weight": number
                  }
                  Update: {
                    "admin_override"?: string | null,"date_joined"?: string,"eligibility_status"?: string,"eligible_amount"?: number,"eligible_units"?: number,"final_share_centavos"?: number,"floor_share_centavos"?: number,"ineligibility_reason"?: string | null,"member_code"?: string,"member_id"?: string,"member_name"?: string,"override_reason"?: string | null,"raw_share"?: number,"rounding_adjustment_centavos"?: number,"run_id"?: string,"share_remainder"?: number,"status_at_cutoff"?: Database["public"]['Enums']["member_status"],"weight"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "profit_share_lines_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "profit_share_lines_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "members"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "profit_share_lines_run_id_fkey"
      columns: ["run_id"]
isOneToOne: false
      referencedRelation: "profit_share_runs"
      referencedColumns: ["id"]
    }
                  ]
                },"profit_share_runs": {
                  Row: {
                    "approved_at": string | null,"approved_by": string | null,"basis": Database["public"]['Enums']["profit_basis"],"basis_days": number,"calculated_at": string,"calculated_by": string,"distributable_centavos": number,"eligible_count": number,"id": string,"member_count": number,"net_profit_centavos": number,"notes": string | null,"period_id": string,"posted_at": string | null,"posted_by": string | null,"posting_self_approved": boolean,"reserve_centavos": number,"rules": NonNullable<Json>,"run_no": number,"self_approved": boolean,"status": string,"supersede_reason": string | null,"supersede_self_approved": boolean,"superseded_at": string | null,"superseded_by": string | null,"total_eligible": number,"total_eligible_units": number
                  }
                  ComputedFields: never
                  Insert: {
                    "approved_at"?: string | null,"approved_by"?: string | null,"basis": Database["public"]['Enums']["profit_basis"],"basis_days": number,"calculated_at"?: string,"calculated_by": string,"distributable_centavos": number,"eligible_count": number,"id"?: string,"member_count": number,"net_profit_centavos": number,"notes"?: string | null,"period_id": string,"posted_at"?: string | null,"posted_by"?: string | null,"posting_self_approved"?: boolean,"reserve_centavos": number,"rules": NonNullable<Json>,"run_no": number,"self_approved"?: boolean,"status"?: string,"supersede_reason"?: string | null,"supersede_self_approved"?: boolean,"superseded_at"?: string | null,"superseded_by"?: string | null,"total_eligible": number,"total_eligible_units": number
                  }
                  Update: {
                    "approved_at"?: string | null,"approved_by"?: string | null,"basis"?: Database["public"]['Enums']["profit_basis"],"basis_days"?: number,"calculated_at"?: string,"calculated_by"?: string,"distributable_centavos"?: number,"eligible_count"?: number,"id"?: string,"member_count"?: number,"net_profit_centavos"?: number,"notes"?: string | null,"period_id"?: string,"posted_at"?: string | null,"posted_by"?: string | null,"posting_self_approved"?: boolean,"reserve_centavos"?: number,"rules"?: NonNullable<Json>,"run_no"?: number,"self_approved"?: boolean,"status"?: string,"supersede_reason"?: string | null,"supersede_self_approved"?: boolean,"superseded_at"?: string | null,"superseded_by"?: string | null,"total_eligible"?: number,"total_eligible_units"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "profit_share_runs_approved_by_fkey"
      columns: ["approved_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "profit_share_runs_calculated_by_fkey"
      columns: ["calculated_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "profit_share_runs_period_id_fkey"
      columns: ["period_id"]
isOneToOne: false
      referencedRelation: "profit_sharing_periods"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "profit_share_runs_posted_by_fkey"
      columns: ["posted_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "profit_share_runs_superseded_by_fkey"
      columns: ["superseded_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"profit_sharing_periods": {
                  Row: {
                    "approved_net_profit_centavos": number | null,"approved_reserve_centavos": number | null,"basis": Database["public"]['Enums']["profit_basis"],"calculation_date": string,"computed_net_profit_centavos": number | null,"created_at": string,"created_by": string,"cutoff_date": string,"distributable_profit_centavos": number | null,"eligibility_rules": NonNullable<Json>,"id": string,"name": string,"override_net_profit_centavos": number | null,"override_reason": string | null,"period_code": string,"period_end": string,"period_start": string,"profit_approved_at": string | null,"profit_approved_by": string | null,"reserve_approved_at": string | null,"reserve_approved_by": string | null,"reserve_mode": Database["public"]['Enums']["profit_reserve_mode"] | null,"reserve_value": string | null,"status": Database["public"]['Enums']["profit_period_status"],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "approved_net_profit_centavos"?: number | null,"approved_reserve_centavos"?: number | null,"basis"?: Database["public"]['Enums']["profit_basis"],"calculation_date": string,"computed_net_profit_centavos"?: number | null,"created_at"?: string,"created_by": string,"cutoff_date": string,"distributable_profit_centavos"?: number | null,"eligibility_rules"?: NonNullable<Json>,"id"?: string,"name": string,"override_net_profit_centavos"?: number | null,"override_reason"?: string | null,"period_code": string,"period_end": string,"period_start": string,"profit_approved_at"?: string | null,"profit_approved_by"?: string | null,"reserve_approved_at"?: string | null,"reserve_approved_by"?: string | null,"reserve_mode"?: Database["public"]['Enums']["profit_reserve_mode"] | null,"reserve_value"?: string | null,"status"?: Database["public"]['Enums']["profit_period_status"],"updated_at"?: string
                  }
                  Update: {
                    "approved_net_profit_centavos"?: number | null,"approved_reserve_centavos"?: number | null,"basis"?: Database["public"]['Enums']["profit_basis"],"calculation_date"?: string,"computed_net_profit_centavos"?: number | null,"created_at"?: string,"created_by"?: string,"cutoff_date"?: string,"distributable_profit_centavos"?: number | null,"eligibility_rules"?: NonNullable<Json>,"id"?: string,"name"?: string,"override_net_profit_centavos"?: number | null,"override_reason"?: string | null,"period_code"?: string,"period_end"?: string,"period_start"?: string,"profit_approved_at"?: string | null,"profit_approved_by"?: string | null,"reserve_approved_at"?: string | null,"reserve_approved_by"?: string | null,"reserve_mode"?: Database["public"]['Enums']["profit_reserve_mode"] | null,"reserve_value"?: string | null,"status"?: Database["public"]['Enums']["profit_period_status"],"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "profit_sharing_periods_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "profit_sharing_periods_profit_approved_by_fkey"
      columns: ["profit_approved_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "profit_sharing_periods_reserve_approved_by_fkey"
      columns: ["reserve_approved_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"repayment_allocations": {
                  Row: {
                    "accrued_from": string,"accrued_to": string,"carry_den": number,"carry_num": number,"created_at": string,"days": number,"interest_paid_centavos": number,"interest_posted_centavos": number,"loan_id": string,"principal_after": number,"principal_paid_centavos": number,"repayment_id": string,"unpaid_interest_after": number
                  }
                  ComputedFields: never
                  Insert: {
                    "accrued_from": string,"accrued_to": string,"carry_den": number,"carry_num": number,"created_at"?: string,"days": number,"interest_paid_centavos": number,"interest_posted_centavos": number,"loan_id": string,"principal_after": number,"principal_paid_centavos": number,"repayment_id": string,"unpaid_interest_after": number
                  }
                  Update: {
                    "accrued_from"?: string,"accrued_to"?: string,"carry_den"?: number,"carry_num"?: number,"created_at"?: string,"days"?: number,"interest_paid_centavos"?: number,"interest_posted_centavos"?: number,"loan_id"?: string,"principal_after"?: number,"principal_paid_centavos"?: number,"repayment_id"?: string,"unpaid_interest_after"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "repayment_allocations_loan_id_fkey"
      columns: ["loan_id"]
isOneToOne: false
      referencedRelation: "loan_balances"
      referencedColumns: ["loan_id"]
    },{
      foreignKeyName: "repayment_allocations_loan_id_fkey"
      columns: ["loan_id"]
isOneToOne: false
      referencedRelation: "loan_details"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "repayment_allocations_loan_id_fkey"
      columns: ["loan_id"]
isOneToOne: false
      referencedRelation: "loans"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "repayment_allocations_repayment_id_fkey"
      columns: ["repayment_id"]
isOneToOne: true
      referencedRelation: "loan_repayments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "repayment_allocations_repayment_id_fkey"
      columns: ["repayment_id"]
isOneToOne: true
      referencedRelation: "loan_statement"
      referencedColumns: ["repayment_id"]
    }
                  ]
                },"system_settings": {
                  Row: {
                    "admin_schedule_digest_enabled": boolean,"allocation_order": (string)[],"contribution_lead_days": number,"contribution_reminders_enabled": boolean,"contribution_schedule_amount_centavos": number,"contribution_schedule_due_days": (number)[],"contribution_schedule_grace_days": number,"contribution_schedule_start": string | null,"currency": string,"day_count_convention": string,"default_interest_method": string,"default_interest_rate_monthly": number,"grace_period_days": number,"id": boolean,"interest_compounding": boolean,"loan_lead_days": number,"loan_reminders_enabled": boolean,"locale": string,"member_code_digits": number,"member_code_prefix": string,"member_interest_rate_monthly": number,"nonmember_interest_rate_monthly": number,"org_name": string,"overdue_on_maturity_balance": boolean,"penalty_enabled": boolean,"penalty_rate_monthly": number,"reminder_timezone": string,"reminders_enabled": boolean,"require_second_admin_for_admin_loans": boolean,"reserve_percent": number,"updated_at": string,"updated_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "admin_schedule_digest_enabled"?: boolean,"allocation_order"?: (string)[],"contribution_lead_days"?: number,"contribution_reminders_enabled"?: boolean,"contribution_schedule_amount_centavos"?: number,"contribution_schedule_due_days"?: (number)[],"contribution_schedule_grace_days"?: number,"contribution_schedule_start"?: string | null,"currency"?: string,"day_count_convention"?: string,"default_interest_method"?: string,"default_interest_rate_monthly"?: number,"grace_period_days"?: number,"id"?: boolean,"interest_compounding"?: boolean,"loan_lead_days"?: number,"loan_reminders_enabled"?: boolean,"locale"?: string,"member_code_digits"?: number,"member_code_prefix"?: string,"member_interest_rate_monthly"?: number,"nonmember_interest_rate_monthly"?: number,"org_name": string,"overdue_on_maturity_balance"?: boolean,"penalty_enabled"?: boolean,"penalty_rate_monthly"?: number,"reminder_timezone"?: string,"reminders_enabled"?: boolean,"require_second_admin_for_admin_loans"?: boolean,"reserve_percent"?: number,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Update: {
                    "admin_schedule_digest_enabled"?: boolean,"allocation_order"?: (string)[],"contribution_lead_days"?: number,"contribution_reminders_enabled"?: boolean,"contribution_schedule_amount_centavos"?: number,"contribution_schedule_due_days"?: (number)[],"contribution_schedule_grace_days"?: number,"contribution_schedule_start"?: string | null,"currency"?: string,"day_count_convention"?: string,"default_interest_method"?: string,"default_interest_rate_monthly"?: number,"grace_period_days"?: number,"id"?: boolean,"interest_compounding"?: boolean,"loan_lead_days"?: number,"loan_reminders_enabled"?: boolean,"locale"?: string,"member_code_digits"?: number,"member_code_prefix"?: string,"member_interest_rate_monthly"?: number,"nonmember_interest_rate_monthly"?: number,"org_name"?: string,"overdue_on_maturity_balance"?: boolean,"penalty_enabled"?: boolean,"penalty_rate_monthly"?: number,"reminder_timezone"?: string,"reminders_enabled"?: boolean,"require_second_admin_for_admin_loans"?: boolean,"reserve_percent"?: number,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Relationships: [
                    
                  ]
                },"withdrawal_allocations": {
                  Row: {
                    "amount_centavos": number,"backfilled": boolean,"contribution_id": string,"created_at": string,"credits_balance_after": number,"eligible_balance_after": number,"from_eligible_centavos": number,"from_other_noneligible_centavos": number,"from_profit_credits_centavos": number,"member_id": string,"other_noneligible_balance_after": number,"total_savings_after": number
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_centavos": number,"backfilled"?: boolean,"contribution_id": string,"created_at"?: string,"credits_balance_after": number,"eligible_balance_after": number,"from_eligible_centavos": number,"from_other_noneligible_centavos"?: number,"from_profit_credits_centavos": number,"member_id": string,"other_noneligible_balance_after"?: number,"total_savings_after": number
                  }
                  Update: {
                    "amount_centavos"?: number,"backfilled"?: boolean,"contribution_id"?: string,"created_at"?: string,"credits_balance_after"?: number,"eligible_balance_after"?: number,"from_eligible_centavos"?: number,"from_other_noneligible_centavos"?: number,"from_profit_credits_centavos"?: number,"member_id"?: string,"other_noneligible_balance_after"?: number,"total_savings_after"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "withdrawal_allocations_contribution_id_fkey"
      columns: ["contribution_id"]
isOneToOne: true
      referencedRelation: "contribution_allocation_summary"
      referencedColumns: ["contribution_id"]
    },{
      foreignKeyName: "withdrawal_allocations_contribution_id_fkey"
      columns: ["contribution_id"]
isOneToOne: true
      referencedRelation: "contribution_details"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "withdrawal_allocations_contribution_id_fkey"
      columns: ["contribution_id"]
isOneToOne: true
      referencedRelation: "contributions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "withdrawal_allocations_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "withdrawal_allocations_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "members"
      referencedColumns: ["id"]
    }
                  ]
                },"withdrawal_requests": {
                  Row: {
                    "approval_version": number,"approved_amount_centavos": number | null,"approved_at": string | null,"approved_by": string | null,"cancelled_at": string | null,"code": string,"created_at": string,"decision_reason": string | null,"id": string,"info_request": string | null,"info_requested_at": string | null,"info_requested_by": string | null,"info_round": number,"member_id": string,"member_reason": string | null,"member_response": string | null,"rejected_at": string | null,"rejected_by": string | null,"rejection_reason": string | null,"released_amount_centavos": number | null,"released_at": string | null,"released_by": string | null,"released_contribution_id": string | null,"released_on": string | null,"requested_amount_centavos": number,"requested_by": string,"requested_release_date": string | null,"responded_at": string | null,"self_approved": boolean,"status": Database["public"]['Enums']["withdrawal_request_status"],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "approval_version"?: number,"approved_amount_centavos"?: number | null,"approved_at"?: string | null,"approved_by"?: string | null,"cancelled_at"?: string | null,"code"?: string,"created_at"?: string,"decision_reason"?: string | null,"id"?: string,"info_request"?: string | null,"info_requested_at"?: string | null,"info_requested_by"?: string | null,"info_round"?: number,"member_id": string,"member_reason"?: string | null,"member_response"?: string | null,"rejected_at"?: string | null,"rejected_by"?: string | null,"rejection_reason"?: string | null,"released_amount_centavos"?: number | null,"released_at"?: string | null,"released_by"?: string | null,"released_contribution_id"?: string | null,"released_on"?: string | null,"requested_amount_centavos": number,"requested_by": string,"requested_release_date"?: string | null,"responded_at"?: string | null,"self_approved"?: boolean,"status"?: Database["public"]['Enums']["withdrawal_request_status"],"updated_at"?: string
                  }
                  Update: {
                    "approval_version"?: number,"approved_amount_centavos"?: number | null,"approved_at"?: string | null,"approved_by"?: string | null,"cancelled_at"?: string | null,"code"?: string,"created_at"?: string,"decision_reason"?: string | null,"id"?: string,"info_request"?: string | null,"info_requested_at"?: string | null,"info_requested_by"?: string | null,"info_round"?: number,"member_id"?: string,"member_reason"?: string | null,"member_response"?: string | null,"rejected_at"?: string | null,"rejected_by"?: string | null,"rejection_reason"?: string | null,"released_amount_centavos"?: number | null,"released_at"?: string | null,"released_by"?: string | null,"released_contribution_id"?: string | null,"released_on"?: string | null,"requested_amount_centavos"?: number,"requested_by"?: string,"requested_release_date"?: string | null,"responded_at"?: string | null,"self_approved"?: boolean,"status"?: Database["public"]['Enums']["withdrawal_request_status"],"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "withdrawal_requests_approved_by_fkey"
      columns: ["approved_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "withdrawal_requests_info_requested_by_fkey"
      columns: ["info_requested_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "withdrawal_requests_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "withdrawal_requests_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "members"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "withdrawal_requests_rejected_by_fkey"
      columns: ["rejected_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "withdrawal_requests_released_by_fkey"
      columns: ["released_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "withdrawal_requests_released_contribution_id_fkey"
      columns: ["released_contribution_id"]
isOneToOne: true
      referencedRelation: "contribution_allocation_summary"
      referencedColumns: ["contribution_id"]
    },{
      foreignKeyName: "withdrawal_requests_released_contribution_id_fkey"
      columns: ["released_contribution_id"]
isOneToOne: true
      referencedRelation: "contribution_details"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "withdrawal_requests_released_contribution_id_fkey"
      columns: ["released_contribution_id"]
isOneToOne: true
      referencedRelation: "contributions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "withdrawal_requests_requested_by_fkey"
      columns: ["requested_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                }
          }
          Views: {
            "account_balances": {
                  Row: {
                    "account_id": string,"approved_count": number | null,"approved_in_centavos": number | null,"approved_out_centavos": number | null,"balance_centavos": number | null,"is_active": boolean,"name": string,"pending_count": number | null,"rejected_count": number | null,"type": Database["public"]['Enums']["account_type"]
                  }
                  ComputedFields: never
                  Relationships: [
                    
                  ]
                },"contribution_allocation_summary": {
                  Row: {
                    "allocated_centavos": number | null,"amount_centavos": number,"contribution_id": string,"member_id": string,"receipt_date": string,"unallocated_centavos": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "contributions_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "contributions_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "members"
      referencedColumns: ["id"]
    }
                  ]
                },"contribution_details": {
                  Row: {
                    "account_id": string,"account_name": string | null,"amount_centavos": number,"contribution_code": string,"created_at": string,"id": string,"kind": Database["public"]['Enums']["contribution_kind"],"ledger_transaction_id": string | null,"ledger_txn_code": string | null,"member_code": string,"member_id": string,"member_name": string,"payment_method": Database["public"]['Enums']["payment_method"],"recorded_by": string,"reference_no": string | null,"remarks": string | null,"reverses_contribution_id": string | null,"status": Database["public"]['Enums']["contribution_status"],"txn_date": string,"verified_at": string | null,"verified_by": string | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "contributions_account_id_fkey"
      columns: ["account_id"]
isOneToOne: false
      referencedRelation: "account_balances"
      referencedColumns: ["account_id"]
    },{
      foreignKeyName: "contributions_account_id_fkey"
      columns: ["account_id"]
isOneToOne: false
      referencedRelation: "financial_accounts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contributions_account_id_fkey"
      columns: ["account_id"]
isOneToOne: false
      referencedRelation: "latest_reconciliations"
      referencedColumns: ["account_id"]
    },{
      foreignKeyName: "contributions_ledger_transaction_id_fkey"
      columns: ["ledger_transaction_id"]
isOneToOne: true
      referencedRelation: "financial_transactions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contributions_ledger_transaction_id_fkey"
      columns: ["ledger_transaction_id"]
isOneToOne: true
      referencedRelation: "general_transactions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contributions_ledger_transaction_id_fkey"
      columns: ["ledger_transaction_id"]
isOneToOne: true
      referencedRelation: "general_transactions"
      referencedColumns: ["reversed_by_transaction_id"]
    },{
      foreignKeyName: "contributions_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "contributions_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "members"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contributions_recorded_by_fkey"
      columns: ["recorded_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contributions_reverses_contribution_id_fkey"
      columns: ["reverses_contribution_id"]
isOneToOne: true
      referencedRelation: "contribution_allocation_summary"
      referencedColumns: ["contribution_id"]
    },{
      foreignKeyName: "contributions_reverses_contribution_id_fkey"
      columns: ["reverses_contribution_id"]
isOneToOne: true
      referencedRelation: "contribution_details"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contributions_reverses_contribution_id_fkey"
      columns: ["reverses_contribution_id"]
isOneToOne: true
      referencedRelation: "contributions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contributions_verified_by_fkey"
      columns: ["verified_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"contribution_schedule_item_details": {
                  Row: {
                    "amount_allocated_centavos": number | null,"amount_due_centavos": number,"due_date": string,"grace_until": string,"id": string,"last_receipt_date": string | null,"member_id": string,"plan_id": string | null,"status": string | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "contribution_schedule_items_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "contribution_schedule_items_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "members"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contribution_schedule_items_plan_id_fkey"
      columns: ["plan_id"]
isOneToOne: false
      referencedRelation: "member_contribution_plans"
      referencedColumns: ["id"]
    }
                  ]
                },"fund_transfer_details": {
                  Row: {
                    "amount_centavos": number,"approved_at": string | null,"approved_by": string | null,"approved_by_name": string | null,"created_at": string,"description": string | null,"from_account_id": string,"from_account_name": string,"id": string,"in_transaction_id": string,"in_txn_code": string,"out_transaction_id": string,"out_txn_code": string,"recorded_by": string,"recorded_by_name": string | null,"reference_no": string | null,"rejected_at": string | null,"rejection_reason": string | null,"reversed_by_transfer_code": string | null,"reversed_by_transfer_id": string | null,"reverses_transfer_code": string | null,"reverses_transfer_id": string | null,"status": Database["public"]['Enums']["approval_status"],"to_account_id": string,"to_account_name": string,"transfer_code": string,"transfer_date": string
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "fund_transfers_approved_by_fkey"
      columns: ["approved_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fund_transfers_from_account_id_fkey"
      columns: ["from_account_id"]
isOneToOne: false
      referencedRelation: "account_balances"
      referencedColumns: ["account_id"]
    },{
      foreignKeyName: "fund_transfers_from_account_id_fkey"
      columns: ["from_account_id"]
isOneToOne: false
      referencedRelation: "financial_accounts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fund_transfers_from_account_id_fkey"
      columns: ["from_account_id"]
isOneToOne: false
      referencedRelation: "latest_reconciliations"
      referencedColumns: ["account_id"]
    },{
      foreignKeyName: "fund_transfers_in_transaction_id_fkey"
      columns: ["in_transaction_id"]
isOneToOne: true
      referencedRelation: "financial_transactions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fund_transfers_in_transaction_id_fkey"
      columns: ["in_transaction_id"]
isOneToOne: true
      referencedRelation: "general_transactions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fund_transfers_in_transaction_id_fkey"
      columns: ["in_transaction_id"]
isOneToOne: true
      referencedRelation: "general_transactions"
      referencedColumns: ["reversed_by_transaction_id"]
    },{
      foreignKeyName: "fund_transfers_out_transaction_id_fkey"
      columns: ["out_transaction_id"]
isOneToOne: true
      referencedRelation: "financial_transactions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fund_transfers_out_transaction_id_fkey"
      columns: ["out_transaction_id"]
isOneToOne: true
      referencedRelation: "general_transactions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fund_transfers_out_transaction_id_fkey"
      columns: ["out_transaction_id"]
isOneToOne: true
      referencedRelation: "general_transactions"
      referencedColumns: ["reversed_by_transaction_id"]
    },{
      foreignKeyName: "fund_transfers_recorded_by_fkey"
      columns: ["recorded_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fund_transfers_reverses_transfer_id_fkey"
      columns: ["reverses_transfer_id"]
isOneToOne: true
      referencedRelation: "fund_transfer_details"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fund_transfers_reverses_transfer_id_fkey"
      columns: ["reverses_transfer_id"]
isOneToOne: true
      referencedRelation: "fund_transfer_details"
      referencedColumns: ["reversed_by_transfer_id"]
    },{
      foreignKeyName: "fund_transfers_reverses_transfer_id_fkey"
      columns: ["reverses_transfer_id"]
isOneToOne: true
      referencedRelation: "fund_transfers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fund_transfers_to_account_id_fkey"
      columns: ["to_account_id"]
isOneToOne: false
      referencedRelation: "account_balances"
      referencedColumns: ["account_id"]
    },{
      foreignKeyName: "fund_transfers_to_account_id_fkey"
      columns: ["to_account_id"]
isOneToOne: false
      referencedRelation: "financial_accounts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fund_transfers_to_account_id_fkey"
      columns: ["to_account_id"]
isOneToOne: false
      referencedRelation: "latest_reconciliations"
      referencedColumns: ["account_id"]
    }
                  ]
                },"general_transactions": {
                  Row: {
                    "account_id": string,"account_name": string,"amount_centavos": number,"approval_status": Database["public"]['Enums']["approval_status"],"approved_at": string | null,"approved_by": string | null,"approved_by_name": string | null,"base_type": Database["public"]['Enums']["txn_type"] | null,"category": Database["public"]['Enums']["txn_category"],"description": string,"direction": Database["public"]['Enums']["txn_direction"],"id": string,"recorded_at": string,"recorded_by": string,"recorded_by_name": string | null,"reference_no": string | null,"rejected_at": string | null,"rejected_by": string | null,"rejection_reason": string | null,"reversed_by_transaction_id": string | null,"reversed_by_txn_code": string | null,"reverses_transaction_id": string | null,"reverses_txn_code": string | null,"txn_code": string,"txn_date": string,"txn_type": Database["public"]['Enums']["txn_type"]
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "financial_transactions_account_id_fkey"
      columns: ["account_id"]
isOneToOne: false
      referencedRelation: "account_balances"
      referencedColumns: ["account_id"]
    },{
      foreignKeyName: "financial_transactions_account_id_fkey"
      columns: ["account_id"]
isOneToOne: false
      referencedRelation: "financial_accounts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "financial_transactions_account_id_fkey"
      columns: ["account_id"]
isOneToOne: false
      referencedRelation: "latest_reconciliations"
      referencedColumns: ["account_id"]
    },{
      foreignKeyName: "financial_transactions_approved_by_fkey"
      columns: ["approved_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "financial_transactions_recorded_by_fkey"
      columns: ["recorded_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "financial_transactions_rejected_by_fkey"
      columns: ["rejected_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "financial_transactions_reverses_transaction_id_fkey"
      columns: ["reverses_transaction_id"]
isOneToOne: true
      referencedRelation: "financial_transactions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "financial_transactions_reverses_transaction_id_fkey"
      columns: ["reverses_transaction_id"]
isOneToOne: true
      referencedRelation: "general_transactions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "financial_transactions_reverses_transaction_id_fkey"
      columns: ["reverses_transaction_id"]
isOneToOne: true
      referencedRelation: "general_transactions"
      referencedColumns: ["reversed_by_transaction_id"]
    }
                  ]
                },"late_posted_transaction_details": {
                  Row: {
                    "affected_period_code": string,"affected_period_id": string,"affected_period_status": Database["public"]['Enums']["profit_period_status"],"amount_centavos": number,"approval_status": Database["public"]['Enums']["approval_status"],"attributed_period_code": string | null,"attributed_period_id": string | null,"attributed_period_status": Database["public"]['Enums']["profit_period_status"] | null,"booking_on": string,"can_restate": boolean | null,"category": Database["public"]['Enums']["txn_category"],"direction": Database["public"]['Enums']["txn_direction"],"entered_at": string,"entered_by": string,"entered_by_name": string | null,"id": string,"original_txn_date": string,"resolution_reason": string | null,"resolved_at": string | null,"resolved_by": string | null,"self_resolved": boolean | null,"status": string,"transaction_id": string,"txn_code": string,"txn_type": Database["public"]['Enums']["txn_type"]
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "late_posted_transactions_affected_period_id_fkey"
      columns: ["affected_period_id"]
isOneToOne: false
      referencedRelation: "profit_sharing_periods"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "late_posted_transactions_attributed_period_id_fkey"
      columns: ["attributed_period_id"]
isOneToOne: false
      referencedRelation: "profit_sharing_periods"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "late_posted_transactions_resolved_by_fkey"
      columns: ["resolved_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "late_posted_transactions_transaction_id_fkey"
      columns: ["transaction_id"]
isOneToOne: true
      referencedRelation: "financial_transactions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "late_posted_transactions_transaction_id_fkey"
      columns: ["transaction_id"]
isOneToOne: true
      referencedRelation: "general_transactions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "late_posted_transactions_transaction_id_fkey"
      columns: ["transaction_id"]
isOneToOne: true
      referencedRelation: "general_transactions"
      referencedColumns: ["reversed_by_transaction_id"]
    }
                  ]
                },"latest_reconciliations": {
                  Row: {
                    "account_id": string,"account_name": string,"account_type": Database["public"]['Enums']["account_type"],"as_of_date": string | null,"changed_since_reconciliation": boolean | null,"counted_balance_centavos": number | null,"current_balance_centavos": number | null,"is_active": boolean,"ledger_balance_centavos": number | null,"ledger_balance_now_centavos": number | null,"notes": string | null,"recon_code": string | null,"reconciliation_id": string | null,"recorded_at": string | null,"recorded_by": string | null,"recorded_by_name": string | null,"status": string | null,"supersedes_id": string | null,"variance_centavos": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "account_reconciliations_recorded_by_fkey"
      columns: ["recorded_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "account_reconciliations_supersedes_id_fkey"
      columns: ["supersedes_id"]
isOneToOne: true
      referencedRelation: "account_reconciliations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "account_reconciliations_supersedes_id_fkey"
      columns: ["supersedes_id"]
isOneToOne: true
      referencedRelation: "latest_reconciliations"
      referencedColumns: ["reconciliation_id"]
    }
                  ]
                },"loan_balances": {
                  Row: {
                    "interest_paid_centavos": number | null,"interest_posted_centavos": number | null,"last_posted_on": string,"loan_code": string,"loan_date": string | null,"loan_id": string,"member_id": string,"principal_centavos": number | null,"principal_outstanding_centavos": number,"principal_paid_centavos": number | null,"repayment_count": number | null,"status": Database["public"]['Enums']["loan_status"],"total_paid_centavos": number | null,"unpaid_interest_posted_centavos": number
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "loans_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "loans_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "members"
      referencedColumns: ["id"]
    }
                  ]
                },"loan_details": {
                  Row: {
                    "application_code": string,"application_id": string,"borrower_name": string,"created_at": string,"day_count_convention": string | null,"due_date": string | null,"id": string,"interest_method": string | null,"loan_code": string,"loan_date": string | null,"member_code": string,"member_id": string,"monthly_rate_percent": number | null,"next_reminder_date": string | null,"overdue_balance_centavos": number | null,"overdue_evaluated_on": string | null,"overdue_grace_ends_on": string | null,"overdue_interest_shortfall_centavos": number | null,"overdue_reason": string | null,"overdue_reminder_due_date": string | null,"overdue_reminder_no": number | null,"principal_centavos": number | null,"purpose": string,"released_at": string | null,"released_by": string | null,"requested_amount_centavos": number,"requested_term_months": number,"review_remarks": string | null,"reviewed_at": string | null,"reviewed_by": string | null,"self_approved": boolean,"self_released": boolean,"status": Database["public"]['Enums']["loan_status"],"submitted_at": string,"submitted_by_admin": boolean,"term_months": number | null,"updated_at": string
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "loans_application_id_fkey"
      columns: ["application_id"]
isOneToOne: true
      referencedRelation: "loan_applications"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loans_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "loans_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "members"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loans_released_by_fkey"
      columns: ["released_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loans_reviewed_by_fkey"
      columns: ["reviewed_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"loan_statement": {
                  Row: {
                    "accrued_from": string,"accrued_to": string,"amount_centavos": number,"days": number,"interest_paid_centavos": number,"interest_posted_centavos": number,"loan_code": string,"loan_id": string,"member_id": string,"paid_on": string,"payment_method": Database["public"]['Enums']["payment_method"],"posting_seq": number,"principal_after_centavos": number,"principal_paid_centavos": number,"reference_no": string | null,"repayment_code": string,"repayment_id": string,"unpaid_interest_after_centavos": number
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "loan_repayments_loan_id_fkey"
      columns: ["loan_id"]
isOneToOne: false
      referencedRelation: "loan_balances"
      referencedColumns: ["loan_id"]
    },{
      foreignKeyName: "loan_repayments_loan_id_fkey"
      columns: ["loan_id"]
isOneToOne: false
      referencedRelation: "loan_details"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loan_repayments_loan_id_fkey"
      columns: ["loan_id"]
isOneToOne: false
      referencedRelation: "loans"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "loan_repayments_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "member_contribution_totals"
      referencedColumns: ["member_id"]
    },{
      foreignKeyName: "loan_repayments_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "members"
      referencedColumns: ["id"]
    }
                  ]
                },"member_contribution_totals": {
                  Row: {
                    "eligible_balance_centavos": number | null,"member_code": string,"member_id": string,"member_name": string,"pending_count": number | null,"profit_share_credit_balance_centavos": number | null,"total_adjustments_centavos": number | null,"total_contributions_centavos": number | null,"total_profit_share_credits_centavos": number | null,"total_savings_centavos": number | null,"total_withdrawals_centavos": number | null,"verified_count": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    
                  ]
                }
          }
          Functions: {
            "account_balance_as_of":
{ Args: { "p_account_id": string,"p_as_of": string }; Returns: number
                           },
"adjust_contribution":
{ Args: { "p_contribution_id": string,"p_new_account_id": string,"p_new_amount_centavos": number,"p_new_txn_date": string,"p_reason": string }; Returns: string
                           },
"admin_create_loan_application":
{ Args: { "p_amount_centavos": number,"p_member_id": string,"p_purpose": string,"p_term_months": number }; Returns: string
                           },
"admin_dashboard_metrics":
{ Args: { "p_as_of"?: string }; Returns: {
              "active_members": number,"as_of": string,"available_funds_centavos": string,"bank_balance_centavos": string,"cash_balance_centavos": string,"e_wallet_balance_centavos": string,"outstanding_interest_centavos": string,"outstanding_principal_centavos": string,"pending_loan_applications": number,"pending_payment_confirmations": number,"total_collections_centavos": string,"total_contributions_centavos": string,"total_loans_released_centavos": string,"total_members": number,"total_savings_centavos": string
            }[]
                           },
"admin_dashboard_series":
{ Args: { "p_year": number }; Returns: Json
                           },
"apply_contribution_remainders":
{ Args: { "p_member": string }; Returns: undefined
                           },
"approve_fund_transfer":
{ Args: { "p_transfer_id": string }; Returns: undefined
                           },
"approve_loan":
{ Args: { "p_loan_id": string,"p_monthly_rate_percent"?: string,"p_principal_centavos": number,"p_remarks"?: string,"p_term_months"?: number }; Returns: string
                           },
"approve_net_profit":
{ Args: { "p_override_centavos"?: number,"p_period_id": string,"p_reason"?: string }; Returns: number
                           },
"approve_period_adjustment":
{ Args: { "p_adjustment_id": string }; Returns: undefined
                           },
"approve_profit_share_run":
{ Args: { "p_run": string }; Returns: boolean
                           },
"approve_reserve":
{ Args: { "p_mode": Database["public"]['Enums']["profit_reserve_mode"],"p_period_id": string,"p_value": string }; Returns: number
                           },
"approve_transaction":
{ Args: { "p_transaction_id": string }; Returns: undefined
                           },
"approve_withdrawal_request":
{ Args: { "p_approved_amount_centavos": number,"p_id": string,"p_reason"?: string }; Returns: undefined
                           },
"calculate_profit_shares":
{ Args: { "p_notes"?: string,"p_period": string }; Returns: string
                           },
"cancel_withdrawal_request":
{ Args: { "p_id": string }; Returns: undefined
                           },
"complete_password_change":
{ Args: Record<PropertyKey, never>; Returns: undefined
                           },
"compute_net_profit":
{ Args: { "p_end": string,"p_start": string }; Returns: {
              "amount_centavos": number,"category": string,"kind": string
            }[]
                           },
"compute_unassigned_late_profit":
{ Args: Record<PropertyKey, never>; Returns: {
              "amount_centavos": number,"category": string,"kind": string
            }[]
                           },
"contribution_allocation_plan":
{ Args: { "p_amount_centavos": number,"p_member": string,"p_receipt_date": string }; Returns: {
              "already_allocated_centavos": number,"amount_applied_centavos": number,"amount_due_centavos": number,"due_date": string,"grace_until": string,"schedule_item_id": string
            }[]
                           },
"contribution_correction_reason":
{ Args: { "p_original_code": string,"p_remarks": string }; Returns: string
                           },
"contribution_due_days_valid":
{ Args: { "p_days": (number)[] }; Returns: boolean
                           },
"contribution_eligible_signed":
{ Args: { "p_amount": number,"p_eligible_part": number,"p_kind": Database["public"]['Enums']["contribution_kind"],"p_reverses": string }; Returns: number
                           },
"contribution_overdue_counts":
{ Args: Record<PropertyKey, never>; Returns: {
              "member_id": string,"overdue_amount_centavos": number,"overdue_count": number
            }[]
                           },
"contribution_schedule_expected":
{ Args: { "p_from": string,"p_member": string,"p_through": string }; Returns: {
              "amount_due_centavos": number,"due_date": string,"grace_until": string,"plan_id": string
            }[]
                           },
"contribution_schedule_member_for":
{ Args: { "p_member": string }; Returns: string
                           },
"contribution_schedule_status":
{ Args: { "p_allocated": number,"p_amount_due": number,"p_due_date": string,"p_grace_until": string,"p_last_receipt": string,"p_today": string }; Returns: string
                           },
"contributions_check_ledger_link":
{ Args: { "p_row": Omit<Database["public"]['Tables']["contributions"]['Row'], Database["public"]['Tables']["contributions"]['ComputedFields']> }; Returns: undefined
                           },
"create_loan_application_record":
{ Args: { "p_amount_centavos": number,"p_by_admin": boolean,"p_member_id": string,"p_purpose": string,"p_submitted_by": string,"p_term_months": number }; Returns: string
                           },
"create_member_contribution_plan":
{ Args: { "p_amount_centavos": number,"p_due_days": (number)[],"p_effective_from": string,"p_effective_to"?: string,"p_member_id": string,"p_reason": string }; Returns: string
                           },
"create_profit_period":
{ Args: { "p_basis"?: Database["public"]['Enums']["profit_basis"],"p_calculation_date"?: string,"p_cutoff_date"?: string,"p_eligibility_rules"?: Json,"p_name"?: string,"p_period_code"?: string,"p_period_end"?: string,"p_period_start"?: string,"p_year"?: number }; Returns: string
                           },
"current_member_id":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"eligible_contribution":
{ Args: { "p_member": string,"p_period": string }; Returns: number
                           },
"end_member_contribution_plan":
{ Args: { "p_effective_to": string,"p_plan_id": string,"p_reason": string }; Returns: undefined
                           },
"ensure_contribution_capacity":
{ Args: { "p_member": string,"p_need_centavos": number,"p_receipt": string }; Returns: undefined
                           },
"ensure_contribution_schedule":
{ Args: { "p_member": string,"p_through": string }; Returns: undefined
                           },
"ensure_contribution_schedule_internal":
{ Args: { "p_member": string,"p_through": string }; Returns: undefined
                           },
"evaluate_loan_overdue":
{ Args: { "p_loan_id": string,"p_today"?: string }; Returns: Record<string, unknown>
                           },
"finalize_application_approval":
{ Args: { "p_admin_id": string,"p_application_id": string,"p_remarks": string,"p_user_id": string }; Returns: Json
                           },
"fund_transfer_check":
{ Args: { "p_row": Json }; Returns: undefined
                           },
"fund_transfer_lock_accounts":
{ Args: { "p_a": string,"p_b": string }; Returns: number
                           },
"income_expense_summary":
{ Args: { "p_from": string,"p_to": string }; Returns: {
              "approved_centavos": number,"approved_count": number,"category": Database["public"]['Enums']["txn_category"],"kind": string,"net_centavos": number,"reversed_centavos": number,"reversed_count": number
            }[]
                           },
"is_active_member":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"is_admin":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"is_future_manila":
{ Args: { "p_at"?: string,"p_date": string }; Returns: boolean
                           },
"is_self_loan":
{ Args: { "p_loan_id": string }; Returns: boolean
                           },
"late_posting_target":
{ Args: { "p_booking": string }; Returns: string
                           },
"late_postings_assign":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"loan_interest_obligation":
{ Args: { "p_as_of": string,"p_loan_id": string }; Returns: number
                           },
"loan_overdue_apply":
{ Args: { "p_actor": string,"p_as_of": string,"p_base_status": Database["public"]['Enums']["loan_status"],"p_loan_id": string,"p_source": string }; Returns: Record<string, unknown>
                           },
"loan_overdue_assess":
{ Args: { "p_as_of": string,"p_loan_id": string }; Returns: Record<string, unknown>
                           },
"loan_post_repayment":
{ Args: { "p_account_id": string,"p_actor": string,"p_amount_centavos": number,"p_loan_id": string,"p_paid_on": string,"p_payment_method": Database["public"]['Enums']["payment_method"],"p_reference_no": string,"p_remarks": string,"p_submission_id": string,"p_today": string }; Returns: string
                           },
"loan_posting_active":
{ Args: { "p_loan_id": string }; Returns: boolean
                           },
"loan_quote":
{ Args: { "p_as_of"?: string,"p_loan_id": string }; Returns: {
              "as_of": string,"days": number,"interest_accrued_since_last_posting_centavos": number,"last_posted_on": string,"loan_id": string,"payoff_centavos": number,"principal_outstanding_centavos": number,"unpaid_interest_posted_centavos": number,"unpaid_interest_total_centavos": number
            }[]
                           },
"loan_review_clean_remarks":
{ Args: { "p_remarks": string }; Returns: string
                           },
"loan_review_require_allowed":
{ Args: { "p_loan": Omit<Database["public"]['Tables']["loans"]['Row'], Database["public"]['Tables']["loans"]['ComputedFields']> }; Returns: boolean
                           },
"loan_status_transition_allowed":
{ Args: { "p_from": Database["public"]['Enums']["loan_status"],"p_to": Database["public"]['Enums']["loan_status"] }; Returns: boolean
                           },
"loans_accrue_exact":
{ Args: { "p_convention": string,"p_from": string,"p_principal": number,"p_rate_percent": number,"p_to": string }; Returns: Record<string, unknown>
                           },
"loans_compute_payment":
{ Args: { "p_accrued_from": string,"p_amount": number,"p_carry_den": number,"p_carry_num": number,"p_convention": string,"p_principal": number,"p_rate_percent": number,"p_to": string,"p_unpaid_interest": number }; Returns: Record<string, unknown>
                           },
"manila_date":
{ Args: { "p_at": string }; Returns: string
                           },
"manila_today":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"manila_today_for":
{ Args: { "p_session_user": unknown }; Returns: string
                           },
"mark_all_notifications_read":
{ Args: { "p_category"?: Database["public"]['Enums']["notification_category"] }; Returns: number
                           },
"mark_notification_read":
{ Args: { "p_notification_id": string }; Returns: boolean
                           },
"member_component_floor":
{ Args: { "p_date": string,"p_member_id": string }; Returns: Record<string, unknown>
                           },
"member_contribution_schedule":
{ Args: { "p_from"?: string,"p_member"?: string,"p_to"?: string }; Returns: {
              "amount_allocated_centavos": number,"amount_due_centavos": number,"due_date": string,"grace_until": string,"id": string,"member_id": string,"plan_id": string,"status": string
            }[]
                           },
"member_credit_balance_as_of":
{ Args: { "p_date": string,"p_member_id": string }; Returns: number
                           },
"member_credit_balance_centavos":
{ Args: { "p_member_id": string }; Returns: number
                           },
"member_eligible_balance_as_of":
{ Args: { "p_date": string,"p_member_id": string }; Returns: number
                           },
"member_eligible_balance_centavos":
{ Args: { "p_member_id": string }; Returns: number
                           },
"member_profit_share_credits_centavos":
{ Args: { "p_member_id": string }; Returns: number
                           },
"member_reminders":
{ Args: { "p_member_id": string }; Returns: {
              "accrued_interest_centavos": number,"amount_due_centavos": number,"amount_paid_centavos": number,"days_left_in_grace": number,"days_to_due": number,"due_date": string,"entity_id": string,"entity_ref": string,"grace_until": string,"installment_no": number,"kind": string,"link_path": string,"member_id": string,"official_status": string,"principal_outstanding_centavos": number,"reminder_status": string,"scheduled_amount_centavos": number,"stage": string,"total_outstanding_centavos": number
            }[]
                           },
"member_savings_centavos":
{ Args: { "p_member_id": string }; Returns: number
                           },
"member_status_at":
{ Args: { "p_date": string,"p_member": string }; Returns: Database["public"]['Enums']["member_status"]
                           },
"modify_approved_withdrawal":
{ Args: { "p_id": string,"p_new_approved_amount_centavos": number,"p_reason": string }; Returns: undefined
                           },
"my_profit_share_credits":
{ Args: Record<PropertyKey, never>; Returns: {
              "amount_centavos": string,"basis": Database["public"]['Enums']["profit_basis"],"credit_code": string,"credit_id": string,"cutoff_date": string,"distributable_centavos": string,"eligible_amount": string,"final_share_centavos": string,"net_profit_centavos": string,"period_code": string,"period_end": string,"period_name": string,"period_start": string,"posted_on": string,"raw_share": string,"reason": string,"reserve_centavos": string,"reverses_credit_id": string,"rounding_adjustment_centavos": string,"total_eligible": string,"weight": string
            }[]
                           },
"my_reminders":
{ Args: Record<PropertyKey, never>; Returns: {
              "accrued_interest_centavos": number,"amount_due_centavos": number,"amount_paid_centavos": number,"days_left_in_grace": number,"days_to_due": number,"due_date": string,"entity_id": string,"entity_ref": string,"grace_until": string,"installment_no": number,"kind": string,"link_path": string,"member_id": string,"official_status": string,"principal_outstanding_centavos": number,"reminder_status": string,"scheduled_amount_centavos": number,"stage": string,"total_outstanding_centavos": number
            }[]
                           },
"next_member_code":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"notification_date":
{ Args: { "p_date": string }; Returns: string
                           },
"notification_member_label":
{ Args: { "p_member_id": string }; Returns: string
                           },
"notification_peso":
{ Args: { "p_centavos": number }; Returns: string
                           },
"notification_schedule_run":
{ Args: { "p_count": number,"p_first": string,"p_last": string,"p_status": string }; Returns: string
                           },
"notification_schedule_status_label":
{ Args: { "p_status": string }; Returns: string
                           },
"notify":
{ Args: { "p_audience": Database["public"]['Enums']["app_role"],"p_body": string,"p_category": Database["public"]['Enums']["notification_category"],"p_entity_id"?: string,"p_entity_ref"?: string,"p_entity_type"?: string,"p_event_key": string,"p_link_path"?: string,"p_recipient": string,"p_severity": Database["public"]['Enums']["notification_severity"],"p_status_label"?: string,"p_title": string }; Returns: number
                           },
"notify_admins":
{ Args: { "p_body": string,"p_category": Database["public"]['Enums']["notification_category"],"p_entity_id"?: string,"p_entity_ref"?: string,"p_entity_type"?: string,"p_event_key": string,"p_link_path"?: string,"p_severity": Database["public"]['Enums']["notification_severity"],"p_status_label"?: string,"p_title": string }; Returns: number
                           },
"notify_member":
{ Args: { "p_body": string,"p_category": Database["public"]['Enums']["notification_category"],"p_entity_id"?: string,"p_entity_ref"?: string,"p_entity_type"?: string,"p_event_key": string,"p_link_path"?: string,"p_member_id": string,"p_severity": Database["public"]['Enums']["notification_severity"],"p_status_label"?: string,"p_title": string }; Returns: number
                           },
"payment_fund_locations":
{ Args: Record<PropertyKey, never>; Returns: {
              "id": string,"name": string
            }[]
                           },
"payment_review_remarks":
{ Args: { "p_remarks": string }; Returns: string
                           },
"pending_payment_confirmations_count":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"post_profit_share_distribution":
{ Args: { "p_confirm_code": string,"p_run_id": string }; Returns: {
              "already_posted": boolean,"credit_count": number,"period_code": string,"period_id": string,"posted_at": string,"posted_by": string,"posting_self_approved": boolean,"run_id": string,"status": string,"total_credited_centavos": string
            }[]
                           },
"post_verified_contribution":
{ Args: { "p_account_id": string,"p_actor": string,"p_amount_centavos": number,"p_description_note"?: string,"p_kind": Database["public"]['Enums']["contribution_kind"],"p_member_id": string,"p_payment_method": Database["public"]['Enums']["payment_method"],"p_reference_no": string,"p_remarks": string,"p_txn_date": string }; Returns: string
                           },
"preview_contribution_allocation":
{ Args: { "p_amount_centavos": number,"p_member": string,"p_receipt_date": string }; Returns: {
              "already_allocated_centavos": number,"amount_applied_centavos": number,"amount_due_centavos": number,"due_date": string,"schedule_item_id": string,"status_after": string
            }[]
                           },
"profile_is_borrower":
{ Args: { "p_member_id": string,"p_profile_id": string }; Returns: boolean
                           },
"profit_basis_days":
{ Args: { "p_basis": Database["public"]['Enums']["profit_basis"],"p_cutoff": string,"p_start": string }; Returns: number
                           },
"profit_eligibility_rules_normalize":
{ Args: { "p_rules": Json }; Returns: Json
                           },
"profit_eligibility_rules_valid":
{ Args: { "p_rules": Json }; Returns: boolean
                           },
"profit_eligible_units":
{ Args: { "p_basis": Database["public"]['Enums']["profit_basis"],"p_cutoff": string,"p_member": string,"p_start": string }; Returns: number
                           },
"profit_lines":
{ Args: { "p_end": string,"p_start": string,"p_unassigned": boolean }; Returns: {
              "amount_centavos": number,"category": string,"kind": string
            }[]
                           },
"profit_period_has_shares":
{ Args: { "p_period_id": string }; Returns: boolean
                           },
"profit_period_require_admin":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"profit_period_snapshot":
{ Args: { "p": Json }; Returns: Json
                           },
"profit_ratio":
{ Args: { "p_den": number,"p_num": number }; Returns: number
                           },
"profit_reserve_amount":
{ Args: { "p_mode": Database["public"]['Enums']["profit_reserve_mode"],"p_net": number,"p_value": string }; Returns: number
                           },
"profit_share_build":
{ Args: { "p_actor": string,"p_notes": string,"p_overrides": Json,"p_period_id": string }; Returns: string
                           },
"profit_share_credit_signed":
{ Args: { "p_amount": number,"p_reverses": string }; Returns: number
                           },
"profit_share_evaluate":
{ Args: { "p_overrides": Json,"p_period_id": string }; Returns: Json
                           },
"profit_share_lock_period":
{ Args: { "p_period_id": string }; Returns: {
              "approved_net_profit_centavos": number | null,
"approved_reserve_centavos": number | null,
"basis": Database["public"]['Enums']["profit_basis"],
"calculation_date": string,
"computed_net_profit_centavos": number | null,
"created_at": string,
"created_by": string,
"cutoff_date": string,
"distributable_profit_centavos": number | null,
"eligibility_rules": NonNullable<Json>,
"id": string,
"name": string,
"override_net_profit_centavos": number | null,
"override_reason": string | null,
"period_code": string,
"period_end": string,
"period_start": string,
"profit_approved_at": string | null,
"profit_approved_by": string | null,
"reserve_approved_at": string | null,
"reserve_approved_by": string | null,
"reserve_mode": Database["public"]['Enums']["profit_reserve_mode"] | null,
"reserve_value": string | null,
"status": Database["public"]['Enums']["profit_period_status"],
"updated_at": string
            }
                          SetofOptions: {
        from: "*"
        to: "profit_sharing_periods"
        isOneToOne: true
        isSetofReturn: false
      } },
"profit_share_posting_summary":
{ Args: { "p_run_id": string }; Returns: {
              "already_posted": boolean,"books_current": boolean,"credited_member_count": number,"distributable_centavos": string,"eligible_member_count": number,"net_profit_centavos": string,"own_credit_centavos": string,"period_code": string,"period_end": string,"period_id": string,"period_name": string,"period_start": string,"period_status": Database["public"]['Enums']["profit_period_status"],"posted_at": string,"posted_by": string,"posted_credit_count": number,"posted_credit_total_centavos": string,"posting_self_approved": boolean,"reserve_centavos": string,"run_id": string,"run_no": number,"run_status": string,"total_distribution_centavos": string,"total_to_credit_centavos": string
            }[]
                           },
"profit_share_run_is_current":
{ Args: { "p_run": string }; Returns: boolean
                           },
"profit_share_self_approved":
{ Args: { "p_actor": string,"p_run": string }; Returns: boolean
                           },
"record_contribution":
{ Args: { "p_account_id": string,"p_amount_centavos": number,"p_kind"?: Database["public"]['Enums']["contribution_kind"],"p_member_id": string,"p_payment_method": Database["public"]['Enums']["payment_method"],"p_reference_no"?: string,"p_remarks"?: string,"p_txn_date": string }; Returns: string
                           },
"record_fund_transfer":
{ Args: { "p_amount_centavos": number,"p_approve"?: boolean,"p_date": string,"p_description"?: string,"p_from": string,"p_reference_no"?: string,"p_to": string }; Returns: string
                           },
"record_general_transaction":
{ Args: { "p_account_id": string,"p_amount_centavos": number,"p_approve"?: boolean,"p_category": Database["public"]['Enums']["txn_category"],"p_description": string,"p_reference_no"?: string,"p_txn_date": string,"p_txn_type": Database["public"]['Enums']["txn_type"] }; Returns: string
                           },
"record_loan_repayment":
{ Args: { "p_account_id": string,"p_amount_centavos": number,"p_loan_id": string,"p_paid_on": string,"p_payment_method": Database["public"]['Enums']["payment_method"],"p_reference_no"?: string,"p_remarks"?: string }; Returns: string
                           },
"record_reconciliation":
{ Args: { "p_account_id": string,"p_as_of": string,"p_counted_centavos": number,"p_notes"?: string }; Returns: string
                           },
"record_transaction":
{ Args: { "p_account_id": string,"p_amount_centavos": number,"p_approve"?: boolean,"p_category"?: Database["public"]['Enums']["txn_category"],"p_description": string,"p_direction": Database["public"]['Enums']["txn_direction"],"p_member_id"?: string,"p_reference_no"?: string,"p_txn_date": string,"p_txn_type": Database["public"]['Enums']["txn_type"] }; Returns: string
                           },
"reject_application":
{ Args: { "p_application_id": string,"p_remarks": string }; Returns: undefined
                           },
"reject_fund_transfer":
{ Args: { "p_reason": string,"p_transfer_id": string }; Returns: undefined
                           },
"reject_loan":
{ Args: { "p_loan_id": string,"p_remarks": string }; Returns: string
                           },
"reject_loan_repayment_submission":
{ Args: { "p_remarks": string,"p_submission_id": string }; Returns: undefined
                           },
"reject_payment_submission":
{ Args: { "p_remarks": string,"p_submission_id": string }; Returns: undefined
                           },
"reject_period_adjustment":
{ Args: { "p_adjustment_id": string,"p_reason": string }; Returns: undefined
                           },
"reject_transaction":
{ Args: { "p_reason": string,"p_transaction_id": string }; Returns: undefined
                           },
"reject_withdrawal_request":
{ Args: { "p_id": string,"p_reason": string }; Returns: undefined
                           },
"release_loan":
{ Args: { "p_account_id": string,"p_loan_id": string,"p_reference_no"?: string,"p_release_date"?: string,"p_remarks"?: string }; Returns: string
                           },
"release_withdrawal_request":
{ Args: { "p_account_id": string,"p_id": string,"p_payment_method": Database["public"]['Enums']["payment_method"],"p_reference_no"?: string,"p_release_date": string,"p_released_amount_centavos": number }; Returns: string
                           },
"reminder_days":
{ Args: { "p_n": number }; Returns: string
                           },
"reminder_items":
{ Args: { "p_member_id"?: string,"p_today": string }; Returns: {
              "accrued_interest_centavos": number,"amount_due_centavos": number,"amount_paid_centavos": number,"days_left_in_grace": number,"days_to_due": number,"due_date": string,"entity_id": string,"entity_ref": string,"grace_until": string,"installment_no": number,"kind": string,"link_path": string,"member_id": string,"official_status": string,"principal_outstanding_centavos": number,"reminder_status": string,"scheduled_amount_centavos": number,"stage": string,"total_outstanding_centavos": number
            }[]
                           },
"reminder_status_label":
{ Args: { "p_status": string }; Returns: string
                           },
"request_period_adjustment":
{ Args: { "p_kind": string,"p_net_profit_centavos"?: number,"p_period_id": string,"p_reason": string,"p_reserve_mode"?: Database["public"]['Enums']["profit_reserve_mode"],"p_reserve_value"?: string }; Returns: string
                           },
"request_withdrawal_info":
{ Args: { "p_id": string,"p_message": string }; Returns: undefined
                           },
"resolve_late_posting_current_period":
{ Args: { "p_id": string,"p_reason": string }; Returns: string
                           },
"resolve_late_posting_restate":
{ Args: { "p_id": string,"p_reason": string }; Returns: string
                           },
"respond_withdrawal_request":
{ Args: { "p_id": string,"p_response": string }; Returns: undefined
                           },
"reverse_contribution":
{ Args: { "p_contribution_id": string,"p_reason": string }; Returns: string
                           },
"reverse_contribution_internal":
{ Args: { "p_actor": string,"p_contribution_id": string,"p_reason": string }; Returns: string
                           },
"reverse_fund_transfer":
{ Args: { "p_reason": string,"p_transfer_id": string }; Returns: string
                           },
"reverse_profit_share_credit":
{ Args: { "p_credit_id": string,"p_reason": string }; Returns: string
                           },
"reverse_transaction":
{ Args: { "p_reason": string,"p_transaction_id": string }; Returns: string
                           },
"round_half_up":
{ Args: { "p_den": number,"p_num": number }; Returns: number
                           },
"run_daily_reminders":
{ Args: { "p_today"?: string }; Returns: {
              "admin_notifications": number,"as_of": string,"member_notifications": number
            }[]
                           },
"run_overdue_evaluation":
{ Args: { "p_today"?: string }; Returns: {
              "as_of": string,"cured": number,"evaluated": number,"newly_overdue": number,"overdue": number,"rows_written": number
            }[]
                           },
"set_admin_member_link":
{ Args: { "p_admin_profile_id": string,"p_member_id": string }; Returns: undefined
                           },
"set_member_notes":
{ Args: { "p_member_id": string,"p_notes": string }; Returns: string
                           },
"set_profit_share_override":
{ Args: { "p_action": string,"p_member": string,"p_reason": string,"p_run": string }; Returns: string
                           },
"submit_contribution_payment":
{ Args: { "p_account_hint"?: string,"p_amount_centavos": number,"p_member_note"?: string,"p_paid_on": string,"p_payment_method": Database["public"]['Enums']["payment_method"],"p_receipt_path"?: string,"p_reference_no"?: string }; Returns: string
                           },
"submit_loan_application":
{ Args: { "p_amount_centavos": number,"p_purpose": string,"p_term_months": number }; Returns: string
                           },
"submit_loan_repayment":
{ Args: { "p_account_hint"?: string,"p_amount_centavos": number,"p_loan_id": string,"p_member_note"?: string,"p_paid_on": string,"p_payment_method": Database["public"]['Enums']["payment_method"],"p_receipt_path"?: string,"p_reference_no"?: string }; Returns: string
                           },
"submit_withdrawal_request":
{ Args: { "p_amount_centavos": number,"p_reason"?: string,"p_requested_release_date"?: string }; Returns: string
                           },
"supersede_approved_profit_share_run":
{ Args: { "p_reason": string,"p_run_id": string }; Returns: boolean
                           },
"update_profit_period_draft":
{ Args: { "p_basis"?: Database["public"]['Enums']["profit_basis"],"p_calculation_date"?: string,"p_cutoff_date"?: string,"p_eligibility_rules"?: Json,"p_name"?: string,"p_period_end"?: string,"p_period_id": string,"p_period_start"?: string }; Returns: undefined
                           },
"verify_loan_repayment_submission":
{ Args: { "p_account_id"?: string,"p_paid_on"?: string,"p_remarks"?: string,"p_submission_id": string }; Returns: string
                           },
"verify_payment_submission":
{ Args: { "p_account_id": string,"p_remarks"?: string,"p_submission_id": string,"p_txn_date"?: string }; Returns: string
                           },
"withdrawal_request_available_centavos":
{ Args: { "p_exclude_request"?: string,"p_member_id": string }; Returns: number
                           },
"withdrawal_request_check_amount":
{ Args: { "p_amount": number,"p_what": string }; Returns: undefined
                           },
"withdrawal_request_check_available":
{ Args: { "p_action": string,"p_amount": number,"p_r": Omit<Database["public"]['Tables']["withdrawal_requests"]['Row'], Database["public"]['Tables']["withdrawal_requests"]['ComputedFields']> }; Returns: undefined
                           },
"withdrawal_request_check_text":
{ Args: { "p_required": boolean,"p_text": string,"p_what": string }; Returns: string
                           },
"withdrawal_request_lock_admin":
{ Args: { "p_id": string }; Returns: {
              "approval_version": number,
"approved_amount_centavos": number | null,
"approved_at": string | null,
"approved_by": string | null,
"cancelled_at": string | null,
"code": string,
"created_at": string,
"decision_reason": string | null,
"id": string,
"info_request": string | null,
"info_requested_at": string | null,
"info_requested_by": string | null,
"info_round": number,
"member_id": string,
"member_reason": string | null,
"member_response": string | null,
"rejected_at": string | null,
"rejected_by": string | null,
"rejection_reason": string | null,
"released_amount_centavos": number | null,
"released_at": string | null,
"released_by": string | null,
"released_contribution_id": string | null,
"released_on": string | null,
"requested_amount_centavos": number,
"requested_by": string,
"requested_release_date": string | null,
"responded_at": string | null,
"self_approved": boolean,
"status": Database["public"]['Enums']["withdrawal_request_status"],
"updated_at": string
            }
                          SetofOptions: {
        from: "*"
        to: "withdrawal_requests"
        isOneToOne: true
        isSetofReturn: false
      } },
"withdrawal_request_lock_member":
{ Args: { "p_member_id": string }; Returns: undefined
                           },
"withdrawal_request_lock_own":
{ Args: { "p_id": string }; Returns: {
              "approval_version": number,
"approved_amount_centavos": number | null,
"approved_at": string | null,
"approved_by": string | null,
"cancelled_at": string | null,
"code": string,
"created_at": string,
"decision_reason": string | null,
"id": string,
"info_request": string | null,
"info_requested_at": string | null,
"info_requested_by": string | null,
"info_round": number,
"member_id": string,
"member_reason": string | null,
"member_response": string | null,
"rejected_at": string | null,
"rejected_by": string | null,
"rejection_reason": string | null,
"released_amount_centavos": number | null,
"released_at": string | null,
"released_by": string | null,
"released_contribution_id": string | null,
"released_on": string | null,
"requested_amount_centavos": number,
"requested_by": string,
"requested_release_date": string | null,
"responded_at": string | null,
"self_approved": boolean,
"status": Database["public"]['Enums']["withdrawal_request_status"],
"updated_at": string
            }
                          SetofOptions: {
        from: "*"
        to: "withdrawal_requests"
        isOneToOne: true
        isSetofReturn: false
      } },
"withdrawal_request_notify_approved":
{ Args: { "p_id": string,"p_previous": number }; Returns: undefined
                           },
"withdrawal_request_queue":
{ Args: { "p_member_id"?: string,"p_status"?: Database["public"]['Enums']["withdrawal_request_status"] }; Returns: {
              "approval_version": number,"approved_amount_centavos": string,"approved_at": string,"approved_by": string,"available_centavos": string,"code": string,"created_at": string,"decision_reason": string,"exceeds_available": boolean,"id": string,"info_request": string,"member_code": string,"member_id": string,"member_name": string,"member_reason": string,"member_response": string,"member_status": Database["public"]['Enums']["member_status"],"rejection_reason": string,"released_amount_centavos": string,"released_at": string,"released_contribution_code": string,"released_contribution_id": string,"released_on": string,"released_reference_no": string,"requested_amount_centavos": string,"requested_by": string,"requested_release_date": string,"reserved_by_others_centavos": string,"savings_centavos": string,"self_approved": boolean,"status": Database["public"]['Enums']["withdrawal_request_status"],"updated_at": string
            }[]
                           },
"withdrawal_reservation_guard":
{ Args: { "p_amount_centavos": number,"p_member_id": string }; Returns: undefined
                           }
          }
          Enums: {
            "account_type": "cash"|"bank"|"e_wallet"|"other","app_role": "admin"|"member","application_status": "pending"|"approved"|"rejected","approval_status": "pending"|"approved"|"rejected","contribution_kind": "contribution"|"withdrawal","contribution_status": "pending"|"verified"|"rejected","loan_status": "pending"|"approved"|"released"|"active"|"partially_paid"|"fully_paid"|"overdue"|"rejected","member_status": "active"|"inactive"|"suspended","notification_category": "membership"|"contributions"|"loans"|"withdrawals"|"profit_sharing"|"schedules"|"financial"|"system"|"account","notification_severity": "critical"|"action"|"info","payment_method": "cash"|"bank_transfer"|"e_wallet"|"other","profit_basis": "savings_balance_at_cutoff"|"contributions_in_period"|"average_daily_balance","profit_period_status": "draft"|"profit_approved"|"reserve_approved"|"calculated"|"approved"|"posted"|"closed","profit_reserve_mode": "fixed"|"percent","txn_category": "loan_interest"|"penalty"|"fee"|"other_income"|"operating"|"bank_charge"|"other_expense"|"none","txn_direction": "in"|"out","txn_type": "receipt"|"disbursement"|"deposit"|"withdrawal"|"transfer"|"contribution"|"loan_release"|"loan_repayment"|"adjustment"|"reversal","withdrawal_request_status": "pending"|"needs_info"|"approved"|"rejected"|"released"|"cancelled"
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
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
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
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
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "graphql_public": {
          Enums: {
            
          }
        },"public": {
          Enums: {
            "account_type": ["cash", "bank", "e_wallet", "other"],"app_role": ["admin", "member"],"application_status": ["pending", "approved", "rejected"],"approval_status": ["pending", "approved", "rejected"],"contribution_kind": ["contribution", "withdrawal"],"contribution_status": ["pending", "verified", "rejected"],"loan_status": ["pending", "approved", "released", "active", "partially_paid", "fully_paid", "overdue", "rejected"],"member_status": ["active", "inactive", "suspended"],"notification_category": ["membership", "contributions", "loans", "withdrawals", "profit_sharing", "schedules", "financial", "system", "account"],"notification_severity": ["critical", "action", "info"],"payment_method": ["cash", "bank_transfer", "e_wallet", "other"],"profit_basis": ["savings_balance_at_cutoff", "contributions_in_period", "average_daily_balance"],"profit_period_status": ["draft", "profit_approved", "reserve_approved", "calculated", "approved", "posted", "closed"],"profit_reserve_mode": ["fixed", "percent"],"txn_category": ["loan_interest", "penalty", "fee", "other_income", "operating", "bank_charge", "other_expense", "none"],"txn_direction": ["in", "out"],"txn_type": ["receipt", "disbursement", "deposit", "withdrawal", "transfer", "contribution", "loan_release", "loan_repayment", "adjustment", "reversal"],"withdrawal_request_status": ["pending", "needs_info", "approved", "rejected", "released", "cancelled"]
          }
        }
} as const
