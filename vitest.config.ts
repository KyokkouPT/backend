import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    // mailer 是进程级依赖；SMTP 集成测试会切换 activeMailer。
    // 测试文件串行执行，避免一个文件的 buildApp/afterAll 覆盖另一个文件的邮件发送器。
    fileParallelism: false,
  },
});
