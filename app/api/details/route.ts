import { NextResponse } from 'next/server';
import pool from '@/lib/db';

const UIDS = [1206, 744, 1029];

type ServiceType = 'mar' | 'code' | 'sup';

type ServiceTableConfig = {
  taskTable: string;
  receiptTable: string;
  contentTable: string | null; // null 表示内容与任务在同一张表
  contentField: 'task_content' | 'title';
};

type ContentRow = {
  task_content?: string | null;
  mobile_content?: string | null;
  submit_content?: string | null;
};

type QueryFilters = {
  uid: number;
  startTimeRaw: string;
  endTimeRaw: string;
  mobile: string;
  statusFilter: string;
  batchId: string;
  orderName: string;
};

const SERVICE_TABLE_MAP: Record<ServiceType, ServiceTableConfig> = {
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

function resolveServiceTables(rawType: string | null): {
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

function formatUnixTime(ts: number | string | null | undefined): string {
  if (!ts) return '-';
  const num = Number(ts);
  if (isNaN(num)) return String(ts);

  const ms = num < 1e12 ? num * 1000 : num;
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date(ms));

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}:${map.second}`;
}

function parseContentEntries(raw: string): Array<Record<string, any>> | null {
  if (!raw.startsWith('[') && !raw.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const objects = list.filter(
      (item): item is Record<string, any> =>
        item !== null && typeof item === 'object' && !Array.isArray(item)
    );
    return objects.length > 0 ? objects : null;
  } catch {
    return null;
  }
}

function extractMobilesFromContent(rowContent: ContentRow | undefined): string[] {
  if (!rowContent) return [];

  const raw = String(
    rowContent.mobile_content || rowContent.submit_content || ''
  ).trim();
  if (!raw) return [];

  const entries = parseContentEntries(raw);
  if (entries) {
    const mobiles = entries
      .map((item) => String(item.mobile ?? '').trim())
      .filter(Boolean);
    if (mobiles.length > 0) return Array.from(new Set(mobiles));
  }

  const matched = raw.match(/1\d{10}/g);
  if (matched && matched.length > 0) return Array.from(new Set(matched));

  return raw
    .split(/[,;\s|]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function extractContentForMobile(
  rowContent: ContentRow | undefined,
  targetMobile: string
): string {
  if (!rowContent) return '';

  const directText = (rowContent.task_content || '').trim();
  if (directText) return directText;

  const fallbackRaw = String(
    rowContent.mobile_content || rowContent.submit_content || ''
  ).trim();
  if (!fallbackRaw) return '';

  const entries = parseContentEntries(fallbackRaw);
  if (entries) {
    const cleanTarget = String(targetMobile ?? '').trim();
    const matched = entries.find(
      (entry) => String(entry.mobile ?? '').trim() === cleanTarget
    );
    const targetEntry = matched || entries[0];
    if (targetEntry?.task_content) return String(targetEntry.task_content);
  }

  return fallbackRaw;
}

function buildTaskFilter(alias: string, opts: QueryFilters) {
  const conds: string[] = [`(${alias}.delete_time = 0 OR ${alias}.delete_time IS NULL)`];
  const params: any[] = [];

  if (!Number.isNaN(opts.uid) && opts.uid > 0) {
    conds.push(`${alias}.uid = ?`);
    params.push(opts.uid);
  } else {
    conds.push(`${alias}.uid IN (${UIDS.map(() => '?').join(',')})`);
    params.push(...UIDS);
  }
  if (opts.batchId) {
    conds.push(`${alias}.task_no = ?`);
    params.push(opts.batchId);
  }
  if (opts.orderName) {
    conds.push(`${alias}.send_msg_id LIKE ?`);
    params.push(`%${opts.orderName}%`);
  }
  if (opts.startTimeRaw) {
    const startVal =
      opts.startTimeRaw.length <= 10 ? `${opts.startTimeRaw} 00:00:00` : opts.startTimeRaw;
    conds.push(`${alias}.create_time >= UNIX_TIMESTAMP(?)`);
    params.push(startVal);
  }
  if (opts.endTimeRaw) {
    if (opts.endTimeRaw.length <= 10) {
      conds.push(
        `${alias}.create_time < UNIX_TIMESTAMP(DATE_ADD(CONCAT(?, ' 00:00:00'), INTERVAL 1 DAY))`
      );
      params.push(opts.endTimeRaw);
    } else {
      conds.push(`${alias}.create_time <= UNIX_TIMESTAMP(?)`);
      params.push(opts.endTimeRaw);
    }
  }

  return { conds, params };
}

// 统一加载正文与号码来源：contentTable 存在查独立内容表，否则直接查 taskTable
async function loadContentsByTaskNos(
  conn: any,
  tables: ServiceTableConfig,
  taskNos: string[]
) {
  const map = new Map<string, ContentRow>();
  if (taskNos.length === 0) return map;

  const targetTable = tables.contentTable || tables.taskTable;
  const contentColExpr =
    tables.contentField === 'title' ? 'title AS task_content' : 'task_content';
  const placeholders = taskNos.map(() => '?').join(',');

  const [rows]: any = await conn.query(
    `
      SELECT
        task_no,
        ${contentColExpr},
        mobile_content,
        submit_content
      FROM ${targetTable}
      WHERE task_no IN (${placeholders})
    `,
    taskNos
  );

  for (const row of rows) {
    if (row.task_no && !map.has(row.task_no)) {
      map.set(row.task_no, row);
    }
  }
  return map;
}

function respondWithDetails(params: {
  start: number;
  timings: Record<string, number>;
  data: any[];
  total: number;
  uniqueTaskCount: number;
  page: number;
  pageSize: number;
  offset: number;
  serviceType: ServiceType;
  filters: QueryFilters;
}) {
  const totalMs = Date.now() - params.start;
  console.log('[短信工单明细查询耗时]', {
    ...params.timings,
    totalMs,
    serviceType: params.serviceType,
    rowCount: params.data.length,
    uniqueTaskCount: params.uniqueTaskCount,
    totalRecords: params.total,
    page: params.page,
    pageSize: params.pageSize,
    offset: params.offset,
    filters: params.filters,
  });

  return NextResponse.json({
    success: true,
    data: params.data,
    total: params.total,
    page: params.page,
    pageSize: params.pageSize,
    elapsed: totalMs,
  });
}

export async function GET(request: Request) {
  const start = Date.now();
  let conn: any;
  const timings: Record<string, number> = {};
  const mark = (name: string, begin: number) => {
    timings[name] = Date.now() - begin;
  };

  try {
    let t = Date.now();
    conn = await pool.getConnection();
    mark('getConnection', t);

    const { searchParams } = new URL(request.url);
    const { serviceType, tables } = resolveServiceTables(
      searchParams.get('serviceType') || searchParams.get('type')
    );

    const page = Math.max(1, Number(searchParams.get('page') || 1));
    const pageSize = Math.min(100, Math.max(1, Number(searchParams.get('pageSize') || 50)));
    const offset = (page - 1) * pageSize;

    const filters: QueryFilters = {
      uid: Number(searchParams.get('uid') || 0),
      startTimeRaw: searchParams.get('startTime')?.trim() || '',
      endTimeRaw: searchParams.get('endTime')?.trim() || '',
      mobile: searchParams.get('mobile')?.trim() || '',
      statusFilter: searchParams.get('status')?.trim() || 'all',
      batchId: searchParams.get('batchId')?.trim() || '',
      orderName: searchParams.get('orderName')?.trim() || '',
    };

    // 分支 1：未知（任务表有记录，回执表无对应 task_no）
    if (filters.statusFilter === 'unknown') {
      t = Date.now();
      const { conds, params } = buildTaskFilter('t', filters);
      conds.push(`
        NOT EXISTS (
          SELECT 1 FROM ${tables.receiptTable} r
          WHERE r.task_no = t.task_no AND r.delete_time = 0
        )
      `);
      const whereSql = conds.join(' AND ');

      const [[countRow]]: any = await conn.query(
        `SELECT COUNT(*) AS total FROM ${tables.taskTable} t WHERE ${whereSql}`,
        params
      );
      const total = Number(countRow?.total || 0);

      const [rows]: any = await conn.query(
        `
          SELECT t.id, t.task_no, t.send_msg_id, t.send_num, t.create_time
          FROM ${tables.taskTable} t
          WHERE ${whereSql}
          ORDER BY t.create_time DESC, t.id DESC
          LIMIT ? OFFSET ?
        `,
        [...params, pageSize, offset]
      );
      mark('detailQuery', t);

      t = Date.now();
      const pageTaskNos = Array.from(
        new Set(rows.map((r: any) => r.task_no).filter(Boolean))
      ) as string[];
      const contentMap = await loadContentsByTaskNos(conn, tables, pageTaskNos);
      mark('contentQuery', t);

      const mobileQuery = filters.mobile.toLowerCase();
      const data = rows
        .map((row: any, idx: number) => {
          const contentRow = contentMap.get(row.task_no);
          const mobiles = extractMobilesFromContent(contentRow);
          if (
            mobileQuery &&
            !mobiles.some((m) => m.toLowerCase().includes(mobileQuery))
          ) {
            return null;
          }

          const primaryMobile = mobiles[0] || '';
          const displayMobile =
            mobiles.length === 0
              ? '-'
              : mobiles.length === 1
              ? mobiles[0]
              : `${mobiles[0]} 等${mobiles.length}个`;
          const parsed = extractContentForMobile(contentRow, primaryMobile);

          return {
            id: `task_${row.id}`,
            seq: offset + idx + 1,
            batchId: row.task_no || '',
            orderName: row.send_msg_id || row.task_no || '-',
            mobile: displayMobile,
            content: parsed || `批次: ${row.task_no || '-'}`,
            billingCount: Number(row.send_num || 1),
            submitTime: formatUnixTime(row.create_time),
            rawStatus: '-',
            statusNote: '未知',
            receiptTime: '-',
          };
        })
        .filter(Boolean);

      return respondWithDetails({
        start,
        timings,
        data,
        total,
        uniqueTaskCount: pageTaskNos.length,
        page,
        pageSize,
        offset,
        serviceType,
        filters,
      });
    }

    // 分支 2：全部 / 成功 / 失败（走回执关联逻辑）
    t = Date.now();
    const { conds: taskConds, params: taskParams } = buildTaskFilter(
      tables.taskTable,
      filters
    );
    const [taskRows]: any = await conn.query(
      `SELECT DISTINCT task_no FROM ${tables.taskTable} WHERE ${taskConds.join(' AND ')}`,
      taskParams
    );
    mark('taskFilterQuery', t);

    const matchedTaskNos = taskRows.map((row: any) => row.task_no).filter(Boolean);
    if (matchedTaskNos.length === 0) {
      return respondWithDetails({
        start,
        timings,
        data: [],
        total: 0,
        uniqueTaskCount: 0,
        page,
        pageSize,
        offset,
        serviceType,
        filters,
      });
    }

    const conditions: string[] = ['r.delete_time = 0'];
    const params: any[] = [];

    if (!Number.isNaN(filters.uid) && filters.uid > 0) {
      conditions.push('r.uid = ?');
      params.push(filters.uid);
    } else {
        conditions.push(`r.uid IN (${UIDS.map(() => '?').join(',')})`);
        params.push(...UIDS);
    }

    if (filters.batchId) {
      conditions.push('r.task_no = ?');
      params.push(filters.batchId);
    }

    conditions.push(`r.task_no IN (${matchedTaskNos.map(() => '?').join(',')})`);
    params.push(...matchedTaskNos);

    if (filters.mobile) {
      conditions.push('r.mobile LIKE ?');
      params.push(`%${filters.mobile}%`);
    }

    const hasReceiptTimeExpr = '(r.create_time IS NOT NULL AND r.create_time > 0)';
    const rawStatusExpr =
      "NULLIF(TRIM(COALESCE(NULLIF(r.status_message, ''), r.real_message)), '')";

    if (filters.statusFilter === 'success') {
      conditions.push(`${hasReceiptTimeExpr} AND ${rawStatusExpr} = 'DELIVRD'`);
    } else if (filters.statusFilter === 'failed') {
      conditions.push(
        `${hasReceiptTimeExpr} AND (${rawStatusExpr} IS NULL OR ${rawStatusExpr} <> 'DELIVRD')`
      );
    }

    const whereSql = conditions.join(' AND ');

    t = Date.now();
    const [[countRow]]: any = await conn.query(
      `SELECT COUNT(*) AS total FROM ${tables.receiptTable} r WHERE ${whereSql}`,
      params
    );
    mark('countQuery', t);
    const total = Number(countRow?.total || 0);

    t = Date.now();
    const [rows]: any = await conn.query(
      `
        SELECT
          r.id,
          r.task_no,
          r.mobile,
          r.uid,
          r.mobile_num,
          r.status_message,
          r.real_message,
          r.create_time,
          r.task_create_time
        FROM ${tables.receiptTable} r
        WHERE ${whereSql}
        ORDER BY r.create_time DESC, r.id DESC
        LIMIT ? OFFSET ?
      `,
      [...params, pageSize, offset]
    );
    mark('detailQuery', t);

    const pageTaskNos = Array.from(
      new Set(rows.map((r: any) => r.task_no).filter(Boolean))
    ) as string[];

    t = Date.now();
    const contentMap = await loadContentsByTaskNos(conn, tables, pageTaskNos);
    mark('contentQuery', t);

    t = Date.now();
    const orderNameMap = new Map<string, string>();
    if (pageTaskNos.length > 0) {
      const [taskMetaRows]: any = await conn.query(
        `
          SELECT task_no, send_msg_id
          FROM ${tables.taskTable}
          WHERE task_no IN (${pageTaskNos.map(() => '?').join(',')})
        `,
        pageTaskNos
      );
      for (const mRow of taskMetaRows) {
        if (mRow.task_no && !orderNameMap.has(mRow.task_no)) {
          orderNameMap.set(mRow.task_no, mRow.send_msg_id || '');
        }
      }
    }
    mark('orderNameQuery', t);

    t = Date.now();
    const data = rows.map((row: any, index: number) => {
      const rawStatus = String(row.status_message || row.real_message || '').trim();
      const hasReceiptTime =
        row.create_time !== null &&
        row.create_time !== undefined &&
        Number(row.create_time) > 0;

      let statusNote = '发送失败';
      if (!hasReceiptTime) {
        statusNote = '未知';
      } else if (rawStatus === 'DELIVRD') {
        statusNote = '发送成功';
      }

      const parsedContent = extractContentForMobile(contentMap.get(row.task_no), row.mobile);
      return {
        id: String(row.id),
        seq: offset + index + 1,
        batchId: row.task_no || '',
        orderName: orderNameMap.get(row.task_no) || row.task_no || '-',
        mobile: row.mobile || '',
        content: parsedContent || `批次: ${row.task_no || '-'}`,
        billingCount: Number(row.mobile_num || 1),
        submitTime: formatUnixTime(row.task_create_time || row.create_time),
        rawStatus,
        statusNote,
        receiptTime: formatUnixTime(row.create_time),
      };
    });
    mark('dataMapping', t);

    return respondWithDetails({
      start,
      timings,
      data,
      total,
      uniqueTaskCount: pageTaskNos.length,
      page,
      pageSize,
      offset,
      serviceType,
      filters,
    });
  } catch (error: any) {
    console.error('查询工单明细失败:', error);
    return NextResponse.json(
      { success: false, error: error.message || '查询失败' },
      { status: 500 }
    );
  } finally {
    if (conn) conn.release();
  }
}