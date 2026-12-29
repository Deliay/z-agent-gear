import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import ArgvListEditor from '../ArgvListEditor'

function ControlledEditor(props: {
  initial: string[]
  disabled?: boolean
  maxItems?: number
  onChange?: (value: string[]) => void
}) {
  const [value, setValue] = useState(props.initial)
  return (
    <ArgvListEditor
      label="测试命令"
      value={value}
      disabled={props.disabled}
      maxItems={props.maxItems}
      addLabel="添加命令行"
      placeholder={(index) => (index === 0 ? '可执行文件占位' : '参数占位')}
      hint="占位符提示：{{cwd}}"
      error="示例错误"
      onChange={(next) => {
        setValue(next)
        props.onChange?.(next)
      }}
    />
  )
}

describe('ArgvListEditor', () => {
  it('T-ARGV1: 渲染行、placeholder 提示、提示槽与错误提示，保留输入内部空格', () => {
    const onChange = vi.fn()
    render(<ControlledEditor initial={['fake-cli']} onChange={onChange} />)

    expect(screen.getByText('占位符提示：{{cwd}}')).toBeDefined()
    expect(screen.getByText('示例错误')).toBeDefined()

    const input = screen.getByLabelText('测试命令 第 1 项') as HTMLInputElement
    expect(input.value).toBe('fake-cli')
    expect(input.placeholder).toBe('可执行文件占位')

    fireEvent.change(input, { target: { value: '  fake  cli  ' } })
    expect(onChange).toHaveBeenLastCalledWith(['  fake  cli  '])
    expect((screen.getByLabelText('测试命令 第 1 项') as HTMLInputElement).value).toBe(
      '  fake  cli  ',
    )
  })

  it('T-ARGV2: 增删行与空项提示', () => {
    const onChange = vi.fn()
    render(<ControlledEditor initial={[]} onChange={onChange} />)

    expect(screen.getByText('暂未配置命令行')).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: '添加命令行' }))
    expect(onChange).toHaveBeenLastCalledWith([''])
    expect(screen.getByLabelText('测试命令 第 1 项')).toBeDefined()
    expect(screen.getByText(/第 1 项为空/)).toBeDefined()

    fireEvent.change(screen.getByLabelText('测试命令 第 1 项'), {
      target: { value: 'fake-cli' },
    })
    expect(screen.queryByText(/第 1 项为空/)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '添加命令行' }))
    expect(screen.getByLabelText('测试命令 第 2 项')).toBeDefined()
    expect(screen.getByText(/第 2 项为空/)).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: '测试命令 删除第 1 项' }))
    expect(onChange).toHaveBeenLastCalledWith([''])
    expect(screen.getByLabelText('测试命令 第 1 项')).toBeDefined()
  })

  it('T-ARGV3: 达到最大行数时禁用添加并提示', () => {
    render(<ControlledEditor initial={['a', 'b']} maxItems={2} />)

    const add = screen.getByRole('button', { name: '添加命令行' }) as HTMLButtonElement
    expect(add.disabled).toBe(true)
    expect(screen.getByText('已达最多 2 项')).toBeDefined()
  })

  it('T-ARGV4: 禁用态禁用输入与增删按钮并暴露 data-disabled', () => {
    render(<ControlledEditor initial={['a']} disabled />)

    const input = screen.getByLabelText('测试命令 第 1 项') as HTMLInputElement
    expect(input.disabled).toBe(true)
    expect(
      (screen.getByRole('button', { name: '测试命令 删除第 1 项' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(
      (screen.getByRole('button', { name: '添加命令行' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(screen.getByTestId('argv-list-editor').getAttribute('data-disabled')).toBe('true')
    expect(screen.getByTestId('argv-list-editor').getAttribute('aria-disabled')).toBe('true')
  })
})
