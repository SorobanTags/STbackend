import { Body, Controller, Get, Param, Post, Put, ConflictException, NotFoundException } from '@nestjs/common';
import { SessionsService } from './sessions.service';
import { CreateSessionDto } from './dto/create-session.dto';
import { UpdateSessionDto } from './dto/update-session.dto';
import { Session } from './entities/session.entity';

@Controller('sessions')
export class SessionsController {
  constructor(private readonly sessionsService: SessionsService) {}

  @Get()
  findAll(): Promise<Session[]> {
    return this.sessionsService.findAll();
  }

  @Get(':id')
  async findOne(@Param('id') id: string): Promise<Session> {
    const session = await this.sessionsService.findOne(id);
    if (!session) {
      throw new NotFoundException(`Session ${id} not found`);
    }
    return session;
  }

  @Post()
  async create(@Body() createSessionDto: CreateSessionDto): Promise<Session> {
    const conflict = await this.sessionsService.findOverlappingSession(
      createSessionDto.instructorId,
      createSessionDto.startsAt,
      createSessionDto.endsAt,
    );
    if (conflict) {
      throw new ConflictException({
        statusCode: 409,
        message: 'Instructor already has an overlapping session',
        conflictingSessionId: conflict.id,
      });
    }
    return this.sessionsService.create(createSessionDto);
  }

  @Put(':id')
  async update(
    @Param('id') id: string,
    @Body() updateSessionDto: UpdateSessionDto,
  ): Promise<Session> {
    const existing = await this.sessionsService.findOne(id);
    if (!existing) {
      throw new NotFoundException(`Session ${id} not found`);
    }

    const instructorId = updateSessionDto.instructorId ?? existing.instructorId;
    const startsAt = updateSessionDto.startsAt ?? existing.startsAt;
    const endsAt = updateSessionDto.endsAt ?? existing.endsAt;

    const conflict = await this.sessionsService.findOverlappingSession(
      instructorId,
      startsAt,
      endsAt,
      id,
    );
    if (conflict) {
      throw new ConflictException({
        statusCode: 409,
        message: 'Instructor already has an overlapping session',
        conflictingSessionId: conflict.id,
      });
    }

    return this.sessionsService.update(id, updateSessionDto);
  }
}
