
import { NextRequest, NextResponse } from "next/server";
import redis from "@/lib/redis";
import crypto from "crypto";

//export const runtime = "nodejs";

const CODE_LENGTH = 5;
const CHARSET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const MAX_ATTEMPTS = 10;

// 生成随机短码
function generateCode(): string {
  const bytes = crypto.randomBytes(CODE_LENGTH);
  let code = "";

  for (let i = 0; i < CODE_LENGTH; i++) {
    code += CHARSET[bytes[i] % CHARSET.length];
  }

  return code;
}

// 自动生成批次号
function generateBatchId(): string {
  const now = new Date();

  const time = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
    String(now.getHours()).padStart(2, "0"),
    String(now.getMinutes()).padStart(2, "0"),
    String(now.getSeconds()).padStart(2, "0"),
  ].join("");

  const random = crypto.randomBytes(3).toString("hex");

  return `SL${time}${random}`;
}

// 生成 Redis Key
function generateRedisKey(shortUrl: string): string {
  const md5 = crypto
    .createHash("md5")
    .update(shortUrl)
    .digest("hex");

  return `index:adidas:shortChain:${md5}`;
}

// 验证长链接
function validateUrl(url: string): boolean {
  try {
    const parsed = new URL(url);

    return (
      parsed.protocol === "http:" ||
      parsed.protocol === "https:"
    );
  } catch {
    return false;
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();

    const longUrl = body.longUrl?.trim();

    if (!longUrl) {
      return NextResponse.json(
        {
          success: false,
          message: "请输入长链接",
        },
        { status: 400 }
      );
    }

    if (!validateUrl(longUrl)) {
      return NextResponse.json(
        {
          success: false,
          message: "请输入合法的 HTTP 或 HTTPS 链接",
        },
        { status: 400 }
      );
    }

    const domain = process.env.SHORT_DOMAIN || "adi0.cc";

    // 服务端自动生成批次号
    const batchId = generateBatchId();

    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      const code = generateCode();

      const shortUrl = `${domain}/?${code}`;
      const redisKey = generateRedisKey(shortUrl);

      const redisValue = JSON.stringify({
        long: longUrl,
        mobile: "",
        batch_id: batchId,
      });

      // NX 避免意外覆盖已有短链
      const result = await redis.set(
        redisKey,
        redisValue,
        "NX"
      );

      if (result === "OK") {
        return NextResponse.json({
          success: true,
          code,
          shortUrl: `https://${shortUrl}`,
          batchId,
          message: "短链生成成功",
        });
      }
    }

    return NextResponse.json(
      {
        success: false,
        message: "短码生成失败，请重试",
      },
      { status: 500 }
    );
  } catch (error) {
    console.error("生成短链失败:", error);

    return NextResponse.json(
      {
        success: false,
        message: "服务器异常，生成短链失败",
      },
      { status: 500 }
    );
  }
}