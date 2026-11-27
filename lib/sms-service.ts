export type ServiceType = 'mar' | 'code' | 'sup';

export type ServiceTableConfig = {
  taskTable: string;
  receiptTable: string;
  contentTable: string | null;
  contentField: 'task_content' | 'title';
};

export const DEFAULT_UIDS = [1206, 744, 1209];

export const SERVICE_TABLE_MAP: Record<ServiceType, ServiceTableConfig> = {
  mar: {
    taskTable: 'yx_user_send_task_cache',
    receiptTable: 'yx_send_task_receipt_cache',
    contentTable: 'yx_user_send_task_content',
    contentField: 'task_content',
  },
  code: {
    taskTable: 'yx_user_send_code_task',
    receiptTable: 'yx_send_code_task_receipt',
    contentTable: 'yx_user_send_code_task_content',
    contentField: 'task_content',
  },
  sup: {
    taskTable: 'yx_user_sup_message',
    receiptTable: 'yx_send_supmessage_task_receipt',
    contentTable: null,
    contentField: 'title',
  },
};

export function resolveServiceTables(rawType: string | null): {
  serviceType: ServiceType;
  tables: ServiceTableConfig;
} {
  const normalized = (rawType?.trim() || 'mar') as ServiceType;
  const serviceType: ServiceType =
    normalized in SERVICE_TABLE_MAP ? normalized : 'mar';
  return {
    serviceType,
    tables: SERVICE_TABLE_MAP[serviceType],
  };
}

export function buildUidFilter(
  alias: string,
  rawUid: string | null,
  defaultUids: number[] = DEFAULT_UIDS
): { clause: string | null; params: number[] } {
  const parsed = Number(rawUid || 0);
  if (!Number.isNaN(parsed) && parsed > 0) {
    return { clause: `${alias}.uid = ?`, params: [parsed] };
  }
  if (defaultUids.length > 0) {
    return {
      clause: `${alias}.uid IN (${defaultUids.map(() => '?').join(',')})`,
      params: [...defaultUids],
    };
  }
  return { clause: null, params: [] };
}