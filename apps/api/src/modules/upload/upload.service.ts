import { BadRequestException, Injectable, InternalServerErrorException, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import * as crypto from "crypto";
import { cleanEnvString } from "../../sanitize-env";

@Injectable()
export class UploadService {
  private readonly logger = new Logger(UploadService.name);

  constructor(private readonly configService: ConfigService) {}

  async uploadImage(file: Express.Multer.File, folder = "Auction 11"): Promise<{ url: string }> {
    if (!file || !file.buffer) {
      throw new BadRequestException("No file provided");
    }

    if (!file.mimetype || !file.mimetype.startsWith("image/")) {
      throw new BadRequestException("Only image files are allowed");
    }

    const cloudName = cleanEnvString(
      this.configService.get<string>("cloudinary.cloudName") || process.env.CLOUDINARY_CLOUD_NAME,
    );
    const apiKey = cleanEnvString(
      this.configService.get<string>("cloudinary.apiKey") || process.env.CLOUDINARY_API_KEY,
    );
    const apiSecret = cleanEnvString(
      this.configService.get<string>("cloudinary.apiSecret") || process.env.CLOUDINARY_API_SECRET,
    );

    if (!cloudName || !apiKey || !apiSecret) {
      this.logger.error("Cloudinary configuration missing in backend environment variables");
      throw new InternalServerErrorException("Image upload service is not configured");
    }

    const timestamp = Math.round(Date.now() / 1000);
    const safeFolder = cleanEnvString(folder) || "Auction 11";
    const paramsToSign: Record<string, string | number> = {
      folder: safeFolder,
      timestamp,
    };

    const stringToSign =
      Object.keys(paramsToSign)
        .sort()
        .map((key) => `${key}=${paramsToSign[key]}`)
        .join("&") + apiSecret;

    const signature = crypto.createHash("sha1").update(stringToSign).digest("hex");

    const uploadFormData = new FormData();
    const blob = new Blob([new Uint8Array(file.buffer)], { type: file.mimetype });
    uploadFormData.append("file", blob, file.originalname || "upload.png");
    uploadFormData.append("api_key", apiKey);
    uploadFormData.append("timestamp", timestamp.toString());
    uploadFormData.append("signature", signature);
    uploadFormData.append("folder", safeFolder);

    const response = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/upload`, {
      method: "POST",
      body: uploadFormData,
    });

    if (!response.ok) {
      const errorBody = (await response.json().catch(() => ({}))) as Record<string, any>;
      const errMsg = errorBody?.error?.message || errorBody?.message || "Failed to upload image to Cloudinary";
      this.logger.error(`Cloudinary upload failed: ${errMsg}`);
      throw new BadRequestException(errMsg);
    }

    const data = (await response.json()) as { secure_url?: string };
    if (!data?.secure_url) {
      throw new InternalServerErrorException("Invalid response from image provider");
    }

    return { url: data.secure_url };
  }
}
