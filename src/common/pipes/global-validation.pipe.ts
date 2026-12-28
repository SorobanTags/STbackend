// global-validation.pipe.ts — issue #184
//
// Until now no ValidationPipe was registered, so none of the class-validator
// decorators on request DTOs ran: any body or query reached the services as-is.
// This pipe is registered in main.ts for every route.
import { ValidationPipe, ValidationPipeOptions } from '@nestjs/common';

export const GLOBAL_VALIDATION_OPTIONS: ValidationPipeOptions = {
  // Drop properties a DTO does not declare, so clients cannot mass-assign
  // fields such as `status` or `platformFeePercent` through an update body.
  whitelist: true,
  // Unknown properties are stripped rather than rejected, so existing clients
  // that send extra fields keep working.
  forbidNonWhitelisted: false,
  // Query strings arrive as strings; convert them to the DTO's declared types.
  transform: true,
  transformOptions: { enableImplicitConversion: true },
  // Report every failing constraint, not just the first per property.
  stopAtFirstError: false,
};

export function createGlobalValidationPipe(): ValidationPipe {
  return new ValidationPipe(GLOBAL_VALIDATION_OPTIONS);
}
